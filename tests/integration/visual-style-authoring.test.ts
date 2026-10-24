import { test, expect, vi } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { StoryboardService } from '../../src/features/storyboard/service';

test('ordinary and continuous authoring use the video copy, including explicit no style', async () =>
  withContinuousFixture(async (f) => {
    f.projects.save({ ...f.project, style: '项目水墨' });
    const video = f.projects.createVideo({ projectId: f.project.id, title: '分镜', brief: '木门' });
    const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
    const llm = { generate: vi.fn().mockResolvedValue('脚本正文') } as any;
    const author = new AuthoringService(f.db, f.projects, settings, llm);
    for (const style of [
      { mode: 'custom', name: '毛毡', prompt: '毛毡纤维柔光' },
      { mode: 'none' },
      { mode: 'inherit' },
    ] as const) {
      const fresh = f.projects.workspace(video.id).video;
      f.projects.saveGenerationSettings({
        videoId: video.id,
        expectedRevision: fresh.revision,
        visualStyle: style,
      });
      await author.generate({ videoId: video.id, stage: 'script' });
      const messages = JSON.stringify(llm.generate.mock.calls.at(-1)[2]);
      expect(messages.includes('毛毡纤维柔光')).toBe(style.mode === 'custom');
      expect(messages.includes('项目水墨')).toBe(style.mode === 'inherit');
    }
    new PromptPresetService(f.db).initializeVideo(f.video.id);
    f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      visualStyle: { mode: 'custom', name: '毛毡', prompt: '毛毡纤维柔光' },
    });
    const continuous = new ContinuousAuthoringService(f.db, f.projects, settings, llm, f.assets);
    const preview = await continuous.preview({ videoId: f.video.id, operation: 'continuous:idea' });
    expect(JSON.stringify(preview.messages)).toContain('毛毡纤维柔光');
    expect(JSON.stringify(preview.messages)).not.toContain('项目水墨');
    await continuous.generate({ videoId: f.video.id, operation: 'continuous:idea' });
    expect(llm.generate.mock.calls.at(-1)[2]).toEqual(preview.messages);
  }));

test('video example previews substitute the effective style in placeholders and JSON', () => {
  const service = new PromptTemplateService();
  const result = service.preview(
    { key: 'script', systemPrompt: '{{visual_style}}', taskPrompt: '{{context_json}}' },
    '本片风格',
  );
  expect(result.system).toBe('本片风格');
  expect(JSON.parse(result.task).style).toBe('本片风格');
});

test('asset and storyboard image prompts receive the same video style', async () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({ projectId: f.project.id, title: '分镜', brief: '木门' });
    f.projects.saveGenerationSettings({
      videoId: video.id,
      expectedRevision: video.revision,
      visualStyle: { mode: 'custom', name: '毛毡', prompt: '毛毡纤维柔光' },
    });
    const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
    const llm = {
      generate: vi
        .fn()
        .mockResolvedValue(JSON.stringify({ zh: '女孩开门', en: 'Girl opens door' })),
    } as any;
    const author = new AuthoringService(f.db, f.projects, settings, llm);
    const asset = f.assets.create({
      projectId: f.project.id,
      videoId: video.id,
      type: 'character',
      name: '女孩',
      description: '黄色外套',
    });
    await author.generateAssetPrompt({ videoId: video.id, assetId: asset.id });
    expect(JSON.stringify(llm.generate.mock.calls.at(-1)[2])).toContain('毛毡纤维柔光');
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [{ title: '开门', description: '女孩推开木门', seconds: 5 }],
    });
    const board = new StoryboardService(f.db, f.projects, f.assets, settings, llm, {} as any),
      shot = board.get({ videoId: video.id }).shots[0];
    await board.generatePrompt({
      videoId: video.id,
      shotId: shot.id,
      expectedRevision: f.projects.workspace(video.id).video.revision,
    });
    expect(JSON.stringify(llm.generate.mock.calls.at(-1)[2])).toContain('毛毡纤维柔光');
  }));

test('an in-flight response cannot overwrite a video whose style has changed', async () =>
  withContinuousFixture(async (f) => {
    new PromptPresetService(f.db).initializeVideo(f.video.id);
    const llm = {
      generate: async () => {
        const v = f.projects.workspace(f.video.id).video;
        f.projects.saveGenerationSettings({
          videoId: v.id,
          expectedRevision: v.revision,
          visualStyle: { mode: 'none' },
        });
        return '旧风格创意';
      },
    } as any;
    const service = new ContinuousAuthoringService(
      f.db,
      f.projects,
      { resolveModel: () => ({ provider: {}, model: {} }) } as any,
      llm,
      f.assets,
    );
    expect(
      (await service.generate({ videoId: f.video.id, operation: 'continuous:idea' })).applied,
    ).toBe(false);
    expect(f.projects.workspace(f.video.id).video.continuous?.motionIntent).not.toBe('旧风格创意');
  }));
