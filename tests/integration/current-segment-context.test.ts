import { test, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { AssetService } from '../../src/features/assets/service';
import { saveAdapterTemplate } from '../helpers/prompt-overrides';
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
    const board = new StoryboardService(
      db,
      projects,
      new AssetService(db, root),
      settings,
      {} as any,
      {} as any,
    );
    const shots = board.get({ videoId: v.id }).shots;
    board.save({
      videoId: v.id,
      expectedRevision: projects.workspace(v.id).video.revision,
      shots: shots.map((shot, index) => ({
        ...shot,
        description: index === 0 ? 'first segment' : 'second segment',
        shots: shot.shots.map((beat) => ({ ...beat, end: 3 })),
        seconds: 3,
      })),
    });
    const video = db.require<any>('video', v.id);
    db.put(
      'video',
      v.id,
      { ...video, stageStates: { ...video.stageStates, assets: 'confirmed' } },
      video.revision,
    );
    // 没有视频工作流时使用“通用视频”写法；自定义它的改写模板。
    const saveT2va = (taskPrompt: string) =>
      saveAdapterTemplate(db, {
        adapterId: BUILTIN_ADAPTER_IDS.genericVideo,
        mode: 'T2VA',
        systemPrompt: 'my H3 guide',
        taskPrompt,
      });
    saveT2va('Duration: {{segment_seconds}}; Creative brief: {{source_description}}');
    const segments = projects.workspace(v.id).segments,
      target = segments[1];
    const adapt = (segmentId: string) =>
      author.generatePrompts({ videoId: v.id, segmentId, step: 'adapt' });
    await adapt(target.id);
    const originalMessages = generate.mock.calls[0][2];
    expect(originalMessages).toEqual([
      { role: 'system', content: 'my H3 guide' },
      {
        role: 'user',
        content:
          'Duration: 3; Creative brief: second segment\n\n只返回 JSON 对象，包含 zh、en 两个非空字符串，分别为中文理解版本与可直接提交的英文提示词。',
      },
    ]);
    saveT2va(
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
    expect(data.storyboard[1].description).toBe('second segment');
    // 完整计划、全部段落和内部版本编号不交给模型，只保留前后段摘要。
    expect(data.plan).toBeUndefined();
    expect(data.segments).toBeUndefined();
    expect(data.sourceRevisions).toBeUndefined();
    expect(data.neighbors).toEqual({
      previous: { title: segments[0].title, description: 'first segment', seconds: 3 },
      next: null,
    });
    // 分镜只保留叙事字段，不带分镜记录的编号、版本和图片状态。
    expect(data.storyboard[1]).toEqual({
      title: 'B',
      description: 'second segment',
      shots: [expect.objectContaining({ start: 0, end: 3 })],
      seconds: 3,
    });
    expect(data.segment).toMatchObject({
      id: target.id,
      order: 1,
      seconds: 3,
      description: 'second segment',
      partIndex: 0,
      partCount: 1,
    });
    expect(data.segment.sourcePlanShot).toMatchObject({
      title: 'B',
      description: 'second segment',
      seconds: 3,
    });
    expect(data.segment.startSeconds).toBe(3);
    expect(data.segment.endSeconds).toBe(6);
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
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
