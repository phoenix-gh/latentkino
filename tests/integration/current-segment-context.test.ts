import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { PromptAdapterService } from '../../src/features/prompts/adapter-service';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
test('adapter rewrite sends exactly the configured pair and only includes context through explicit placeholders', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-current-context-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      p = projects.create({ name: 'P' }),
      v = projects.createVideo({ projectId: p.id, title: 'V', brief: 'whole video brief' });
    settings.saveProvider({
      name: 'mock',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 1000 }],
    });
    db.put('workflow', 'workflow', {
      enabled: true,
      maxSeconds: 5,
      minSeconds: 1,
      durationOptions: [],
    });
    const currentP = db.require<any>('project', p.id);
    projects.save({ ...currentP, videoWorkflowId: 'workflow' });
    const generate = vi.fn(async (..._args: any[]) =>
        JSON.stringify({ zh: '当前段', en: 'current segment' }),
      ),
      author = new AuthoringService(db, projects, settings, { generate } as any);
    author.save({ videoId: v.id, stage: 'script', content: 'script dialogue to preserve' });
    author.save({
      videoId: v.id,
      stage: 'storyboard',
      content: [
        { title: 'A', description: 'first shot', seconds: 3 },
        { title: 'B', description: 'second shot with dialogue', seconds: 8 },
      ],
    });
    const plan = [
      { title: 'A', description: 'first segment', seconds: 3 },
      { title: 'B', description: 'second segment', seconds: 8 },
    ];
    author.save({ videoId: v.id, stage: 'plan', content: plan });
    author.applyPlan(v.id, plan);
    const video = db.require<any>('video', v.id);
    db.put(
      'video',
      v.id,
      { ...video, stageStates: { ...video.stageStates, assets: 'confirmed' } },
      video.revision,
    );
    const adapters = new PromptAdapterService(db);
    let adapter = adapters.create({
      sourceVersionId: `${BUILTIN_ADAPTER_IDS.h3}:v1`,
      name: '我的 H3',
    });
    const saveT2va = (taskPrompt: string) => {
      adapter = adapters.saveVersion({
        adapterId: adapter.id,
        expectedRevision: adapter.revision,
        rewrites: {
          ...adapter.versions[0].rewrites,
          T2VA: { systemPrompt: 'my H3 guide', taskPrompt },
        },
      });
      return adapter.versions.at(-1)!.id;
    };
    let adapterVersionId = saveT2va(
      'Duration: {{segment_seconds}}; Creative brief: {{source_description}}',
    );
    const segments = projects.workspace(v.id).segments,
      target = segments[2];
    const adapt = (segmentId: string) =>
      author.generatePrompts({ videoId: v.id, segmentId, step: 'adapt', adapterVersionId });
    await adapt(target.id);
    const originalMessages = generate.mock.calls[0][2];
    expect(originalMessages).toEqual([
      { role: 'system', content: 'my H3 guide' },
      { role: 'user', content: 'Duration: 3; Creative brief: second segment' },
    ]);
    adapterVersionId = saveT2va(
      'Duration: {{segment_seconds}}; Creative brief: {{source_description}}\n{{context_json}}',
    );
    await adapt(target.id);
    const messages = generate.mock.calls[1][2];
    expect(messages[0].content).toBe('my H3 guide');
    expect(messages[1].content).toContain('whole video brief');
    expect(messages[1].content).toContain('Duration: 3;');
    expect(messages).toHaveLength(2);
    const data = JSON.parse(messages[1].content.split('\n')[1]);
    expect(data.brief).toBe('second segment');
    expect(data.creative).toBe('second segment');
    expect(data.video_brief).toBe('whole video brief');
    expect(data.script).toBe('script dialogue to preserve');
    expect(data.storyboard[1].description).toBe('second shot with dialogue');
    expect(data.plan).toEqual(plan);
    expect(data.segment).toMatchObject({
      id: target.id,
      order: 2,
      seconds: 3,
      description: 'second segment',
      partIndex: 1,
      partCount: 2,
    });
    expect(data.segment.sourcePlanShot).toEqual(plan[1]);
    expect(data.segment.startSeconds).toBe(8);
    expect(data.segment.endSeconds).toBe(11);
    expect(data.scope).toBe('current_segment_only');
    expect(data.generation_mode).toBe('T2VA');
    expect(data.input_manifest).toEqual({
      imageCount: 0,
      images: [],
      firstFrame: null,
      lastFrame: null,
    });
    expect(data.mode_requirements).toContain('T2VA');
    expect(data.mode_requirements).toContain('无参考图');
    expect(projects.workspace(v.id).segments[0].prompts.en).toBe('');
    const legacy = projects.workspace(v.id).segments[1];
    db.put('segment', legacy.id, { ...legacy, planSource: undefined }, legacy.revision);
    await adapt(legacy.id);
    const legacyData = JSON.parse(generate.mock.calls[2][2][1].content.split('\n')[1]);
    expect(legacyData.segment.id).toBe(legacy.id);
    expect(legacyData.segment.seconds).toBe(5);
    expect(legacyData.script).toBe('script dialogue to preserve');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
