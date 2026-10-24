import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { WorkflowAutoBinder } from '../../src/features/workflows/auto-bind';
test('LLM authoring uses saved templates and deterministic planning preserves storyboard identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-stage-templates-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      templates = new PromptTemplateService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V', brief: '创意内容' });
    settings.saveProvider({
      name: 'test',
      baseUrl: 'http://localhost/v1',
      headers: [],
      models: [{ id: 'm', name: 'model', model: 'model', timeoutMs: 1000 }],
      enabled: true,
    });
    const workflow = db.put('workflow', 'workflow', {
      enabled: true,
      maxSeconds: 10,
      durationOptions: [],
      minSeconds: 1,
    }).data;
    ps.save({ ...p, videoWorkflowId: workflow.id });
    const content = {
      script: '故事脚本内容',
      storyboard: JSON.stringify([{ title: '镜头', description: '开门', seconds: 5 }]),
      assets: JSON.stringify([
        { name: '木门', type: 'prop', description: '一扇木门', prompt: '木门图片' },
      ]),
      plan: JSON.stringify([
        {
          title: '镜头',
          description: '开门',
          seconds: 5,
          zh: '推开门',
          en: 'Open the door',
          assetNames: [],
        },
      ]),
    };
    const generate = vi.fn(async (_provider: any, _model: any, messages: any[]) => {
      const step = messages[0].content.split(' ')[0];
      return step === '翻译'
        ? 'Translated prompt'
        : step === 'promptGeneration'
          ? JSON.stringify({ zh: '推开门', en: 'Open the door' })
          : content[step as keyof typeof content];
    });
    const author = new AuthoringService(db, ps, settings, { generate } as any, templates);
    author.confirm({ videoId: v.id, stage: 'brief' });
    for (const stage of ['script', 'assets', 'storyboard', 'plan'] as const) {
      templates.save({
        key: stage,
        systemPrompt: `${stage} {{project_name}}`,
        taskPrompt: '{{video_title}}：{{brief}}',
        expectedRevision: 0,
      });
      const calls = generate.mock.calls.length;
      await author.generate({ videoId: v.id, stage });
      if (stage === 'plan') {
        expect(generate.mock.calls.length).toBe(calls);
        continue;
      }
      const messages = generate.mock.calls.at(-1)![2];
      expect(messages).toEqual([
        { role: 'system', content: `${stage} P` },
        { role: 'user', content: 'V：创意内容' },
      ]);
      author.confirm({ videoId: v.id, stage });
    }
    const planned = ps.workspace(v.id).segments[0];
    expect(planned.prompts.zh).toBe('');
    expect(planned.prompts.en).toBe('');
    templates.save({
      key: 'h3:T2VA',
      systemPrompt: 'promptGeneration {{project_name}}',
      taskPrompt: '{{shot_description}} / {{segment_seconds}} / {{reference_assets}}',
      expectedRevision: 0,
    });
    await author.generatePrompts({ videoId: v.id, segmentId: planned.id });
    expect(generate.mock.calls.at(-1)![2]).toEqual([
      { role: 'system', content: 'promptGeneration P' },
      { role: 'user', content: '开门 / 5 / []' },
    ]);
    expect(ps.workspace(v.id).segments[0].description).toBe(planned.description);
    const native =
      'integrated_multimodal_description: [Shot 1] Open the door.\noverall_soundscape: Birdsong.\nnon_diegetic_music: N/A';
    const beforeNative = ps.workspace(v.id).segments[0];
    ps.saveSegment({ ...beforeNative, prompts: { ...beforeNative.prompts, submitLanguage: 'zh' } });
    generate.mockImplementationOnce(async () => native);
    await author.generatePrompts({ videoId: v.id, segmentId: planned.id });
    expect(ps.workspace(v.id).segments[0].prompts).toMatchObject({
      zh: '推开门',
      en: native,
      submitLanguage: 'en',
      syncState: 'outdated',
    });
    const beforeInvalid = ps.workspace(v.id).segments[0];
    generate.mockImplementationOnce(async () => '{"zh":"only Chinese"}');
    await expect(
      author.generatePrompts({ videoId: v.id, segmentId: planned.id }),
    ).rejects.toMatchObject({ code: 'INVALID_PROMPTS' });
    expect(ps.workspace(v.id).segments[0]).toEqual(beforeInvalid);
    generate.mockImplementationOnce(async () => {
      const current = ps.workspace(v.id).segments[0];
      ps.saveSegment({ ...current, description: '用户新修改' });
      return JSON.stringify({ zh: 'stale', en: 'stale' });
    });
    await expect(
      author.generatePrompts({ videoId: v.id, segmentId: planned.id }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(ps.workspace(v.id).segments[0].prompts).toEqual(beforeInvalid.prompts);
    templates.save({
      key: 'translate',
      systemPrompt: '翻译 {{target_language}}',
      taskPrompt: '{{source_language}}：{{source_prompt}}',
      expectedRevision: 0,
    });
    const segment = ps.workspace(v.id).segments[0];
    await author.translate({ videoId: v.id, segmentId: segment.id, from: 'zh' });
    expect(generate.mock.calls.at(-1)![2]).toEqual([
      { role: 'system', content: '翻译 英文' },
      { role: 'user', content: '中文：推开门' },
    ]);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('AI binding uses builtins despite legacy overrides and still hides credentials', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-bind-template-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const templates = new PromptTemplateService(db);
    db.put('preference', 'llm-template:workflowBinding', {
      systemPrompt: 'legacy override',
      taskPrompt: 'legacy task',
    });
    expect(templates.list().some((t) => t.key === 'workflowBinding')).toBe(false);
    expect(() =>
      templates.save({
        key: 'workflowBinding',
        systemPrompt: 'override',
        taskPrompt: 'override',
        expectedRevision: 1,
      }),
    ).toThrow(expect.objectContaining({ code: 'TEMPLATE_NOT_EDITABLE' }));
    expect(() =>
      templates.preview({
        key: 'workflowBinding',
        systemPrompt: 'override',
        taskPrompt: 'override',
      }),
    ).toThrow(expect.objectContaining({ code: 'TEMPLATE_NOT_EDITABLE' }));
    const generate = vi.fn(async () =>
        JSON.stringify({ bindings: [{ source: 'prompt', nodeId: '1', input: 'text' }] }),
      ),
      binder = new WorkflowAutoBinder(
        { resolveModel: () => ({ provider: {}, model: { name: 'mock' } }) } as any,
        { generate } as any,
        templates,
      );
    await binder.analyze({
      outputType: 'video',
      template: {
        '1': { class_type: 'Text', inputs: { text: 'sample', api_key: 'hidden-secret' } },
      },
    });
    expect(templates.get('workflowBinding').systemPrompt).toBe(
      new PromptTemplateService().get('workflowBinding').systemPrompt,
    );
    expect(JSON.stringify(generate.mock.calls)).not.toContain('legacy override');
    expect(JSON.stringify(generate.mock.calls)).not.toContain('hidden-secret');
    expect(JSON.stringify(generate.mock.calls)).toContain('已隐藏');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
