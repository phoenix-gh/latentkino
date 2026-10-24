import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { AssetService } from '../../src/features/assets/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { resolveVideoRequest } from '../../src/features/prompts/request-resolver';
test('text-only first request has no image dependency, preview matches request and stale template response is preserved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-ca-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db),
      p = projects.create({ name: 'P' }),
      v = projects.createVideo({
        projectId: p.id,
        title: 'C',
        brief: '森林小路持续向前',
        productionMode: 'continuous',
      }),
      presets = new PromptPresetService(db),
      config = presets.initializeVideo(v.id);
    db.put('workflow', 'wf', {
      enabled: true,
      outputType: 'video',
      modes: ['T2VA'],
      promptProfileId: 'h3',
    });
    let captured: any;
    let release: ((x: string) => void) | undefined;
    const author = new ContinuousAuthoringService(
      db,
      projects,
      { resolveModel: () => ({ provider: {}, model: {} }) } as any,
      {
        generate: async (_p: any, _m: any, m: any) => {
          captured = m;
          return await new Promise<string>((r) => (release = r));
        },
      } as any,
      new AssetService(db, join(root, 'media')),
      presets,
    );
    const input = {
      videoId: v.id,
      operation: 'continuous:first' as const,
      workflowId: 'wf',
      segmentId: projects.workspace(v.id).segments[0].id,
    };
    const preview = await author.preview(input),
      pending = author.generate(input);
    await new Promise((r) => setTimeout(r, 10));
    expect(captured).toEqual(preview.messages);
    expect(JSON.stringify(captured)).toContain('T2VA');
    expect(captured.every((m: any) => typeof m.content === 'string')).toBe(true);
    presets.saveOperation({
      videoId: v.id,
      operation: 'continuous:first',
      systemPrompt: '新规则',
      taskPrompt: '{{context_json}}',
      expectedRevision: config.revision,
    });
    release!(JSON.stringify({ zh: '沿路前行', en: 'Move forward along the trail.' }));
    const response = await pending;
    expect(response.applied).toBe(false);
    expect(db.list('authoring_response', v.id)).toHaveLength(1);
    expect(projects.workspace(v.id).segments[0].prompts.en).toBe('');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('the same I2VA model guide uses independent first and continuation operation templates', async () =>
  withContinuousFixture(async (f) => {
    const presets = new PromptPresetService(f.db),
      config = presets.initializeVideo(f.video.id);
    f.db.put('workflow', 'i2va-profile', {
      enabled: true,
      outputType: 'video',
      modes: ['I2VA'],
      promptProfileId: 'h3',
    });
    const base = {
      videoId: f.video.id,
      workflowId: 'i2va-profile',
      generationMode: 'I2VA' as const,
      values: { context_json: '当前真实任务内容' },
    };
    const first = resolveVideoRequest(f.db, { ...base, operation: 'continuous:first' }),
      continuation = resolveVideoRequest(f.db, { ...base, operation: 'continuous:continue' });
    expect(first.messages[0].content).toContain('第一段');
    expect(continuation.messages[0].content).toContain('从实际选定帧继续');
    expect(continuation.messages[0].content).not.toContain('未安排动作的剩余时长明确保持结束姿态');
    expect(first.profileRevision).toBe(continuation.profileRevision);
    presets.saveOperation({
      videoId: f.video.id,
      operation: 'continuous:continue',
      systemPrompt: '仅修改续接规则 {{model_guide}}',
      taskPrompt: '{{context_json}}',
      expectedRevision: config.revision,
    });
    expect(resolveVideoRequest(f.db, { ...base, operation: 'continuous:first' }).messages).toEqual(
      first.messages,
    );
    expect(
      resolveVideoRequest(f.db, { ...base, operation: 'continuous:continue' }).messages[0].content,
    ).toContain('仅修改续接规则');
  }));
