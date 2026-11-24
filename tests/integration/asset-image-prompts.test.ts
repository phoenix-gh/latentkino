import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { ImageCreationService } from '../../src/features/assets/image-service';
import type { Asset, Job } from '../../src/shared/domain';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { AuthoringService } from '../../src/features/authoring/service';
import { NO_COMPOSITION } from '../../src/shared/asset-template';
import { applyExtractedAssets } from '../../src/features/assets/extraction';

test('其他图片直接使用画面描述作为生成提示词', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {} as never);
    const design = '透明背景，白色的节目角标';
    const prompt = await authoring.generateImageCreationStage({
      projectId: fixture.project.id,
      assetType: 'other',
      name: '节目角标',
      stage: 'imagePrompt',
      design,
    });
    expect(prompt.text).toBe(design);
    const jobs = setup(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'other',
      name: '节目角标',
      design,
      prompt: prompt.text,
    });
    const job = jobs.generateAsset({ assetId: asset.id, parameters: { width: 512 } });
    expect(job.snapshot.parameters?.prompt).toBe(design);
    expect(job.snapshot.assetContent?.type).toBe('other');
  }));

function setup(
  f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0],
  baseUrl = 'http://127.0.0.1:1',
) {
  const settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'Images',
    baseUrl,
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(f.db).save({
    name: 'Images',
    serviceId: service.id,
    outputType: 'image',
    template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
    outputNodes: ['1'],
  });
  f.projects.save({ ...f.project, imageWorkflowId: workflow.id, style: '项目水墨画风' });
  return new GenerationService(f.db, f.projects, f.assets, settings, () => {});
}

test('new extracted assets use the same template as the editor and respect no composition', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setup(fixture);
    applyExtractedAssets(fixture.db, fixture.video, [
      { name: '雨衣女孩', type: 'character', brief: '活泼', prompt: '黄色雨衣，蓝色雨靴' },
    ]);
    const extracted = fixture.db.list<Asset>('asset').find((asset) => asset.name === '雨衣女孩')!;
    expect(extracted).toMatchObject({ design: '黄色雨衣，蓝色雨靴', prompt: '' });
    const asset = fixture.assets.save({
      ...extracted,
      templateSelections: { composition: NO_COMPOSITION },
    });
    const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const authoring = new AuthoringService(fixture.db, fixture.projects, settings, {} as never);
    const preview = await authoring.generateImageCreationStage({
      projectId: asset.projectId,
      assetId: asset.id,
      assetType: 'character',
      name: asset.name,
      stage: 'imagePrompt',
    });
    const job = jobs.generateAsset({ assetId: asset.id });
    expect(job.snapshot.prompt).toBe(preview.text);
    expect(job.snapshot.prompt).toContain('黄色雨衣，蓝色雨靴');
    expect(job.snapshot.prompt).not.toContain('三视图');
    expect(job.snapshot.prompt).not.toContain('纯白背景');
    expect(job.snapshot.assetContent?.prompt).toBe(preview.text);
  }));

test.each([
  { mode: 'inherit', style: '项目水墨画风' },
  { mode: 'custom', style: '毛毡纤维，柔和照明' },
  { mode: 'none', style: '' },
] as const)(
  'asset generation builds the current template with effective $mode style without rewriting design',
  async ({ mode, style }) =>
    withContinuousFixture(async (f) => {
      const jobs = setup(f);
      f.projects.saveGenerationSettings({
        videoId: f.video.id,
        expectedRevision: f.video.revision,
        visualStyle: mode === 'custom' ? { mode, name: '毛毡', prompt: style } : { mode },
      });
      for (const [type, label] of [
        ['character', '角色'],
        ['scene', '场景'],
        ['prop', '道具'],
      ] as const) {
        const body = '需要保留的主体细节';
        const asset = f.assets.create({
          projectId: f.project.id,
          videoId: f.video.id,
          type,
          name: label,
          description: '简短介绍',
          design: body,
          prompt: '',
        });
        const job = jobs.generateAsset({ assetId: asset.id });
        const final = job.snapshot.prompt;
        const preview = new AssetTemplateService(f.db).buildImagePrompt({
          projectId: asset.projectId,
          assetId: asset.id,
        });
        expect(final).toBe(preview);
        expect(final).toContain(body);
        if (style) expect(final).toContain(style);
        else expect(final).not.toContain('项目水墨画风');
        expect(final.match(/需要保留的主体细节/g)).toHaveLength(1);
        expect(job.snapshot.assetContent?.prompt).toBe(final);
        expect(job.snapshot.prompts.zh).toBe(final);
        expect(f.db.require<Asset>('asset', asset.id)).toMatchObject({ design: body, prompt: '' });
        // 重试始终从画面描述组装，不能把上次完整提示词再次套进模板。
        f.db.put('job', job.id, { ...job, status: 'failed' }, job.revision);
        expect(jobs.generateAsset({ assetId: asset.id }).snapshot.prompt).toBe(final);
      }
    }),
);

test('shared assets use project style and storyboard frames retain their existing prompt', async () =>
  withContinuousFixture(async (f) => {
    const jobs = setup(f);
    const shared = f.assets.create({
      projectId: f.project.id,
      type: 'prop',
      name: '信封',
      description: '',
      design: '带有红色封蜡的信封',
      prompt: '',
    });
    expect(jobs.generateAsset({ assetId: shared.id }).snapshot.prompt).toContain('项目水墨画风');
    const frame = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'frame',
      name: '分镜首帧',
      description: '',
      prompt: '女孩在门口举起信封，近景',
    });
    expect(jobs.generateAsset({ assetId: frame.id }).snapshot.prompt).toBe(frame.prompt);
  }));

test.each(['custom', 'none'] as const)(
  'image creation respects an existing asset video style: %s',
  async (mode) =>
    withContinuousFixture(async (f) => {
      const jobs = setup(f),
        settings = new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} });
      const images = new ImageCreationService(f.db, f.assets, settings, jobs, () => {});
      try {
        f.projects.saveGenerationSettings({
          videoId: f.video.id,
          expectedRevision: f.video.revision,
          visualStyle:
            mode === 'custom' ? { mode, name: '毛毡', prompt: '本集毛毡纤维' } : { mode },
        });
        const asset = f.assets.create({
          projectId: f.project.id,
          videoId: f.video.id,
          type: 'prop',
          name: '信封',
          description: '',
          design: '封蜡信封',
          prompt: '',
        });
        const input = {
          projectId: f.project.id,
          assetId: asset.id,
          source: 'workflow' as const,
          workflowId: f.projects.workspace(f.video.id).project.imageWorkflowId,
          assetType: asset.type,
          name: asset.name,
          prompt: new AssetTemplateService(f.db).buildImagePrompt({
            projectId: asset.projectId,
            assetId: asset.id,
            imageSize: '1024x1024',
          }),
          size: '1024x1024',
        };
        const record = images.create(input);
        expect(record.finalPrompt).not.toContain('项目水墨画风');
        expect(record.finalPrompt?.includes('本集毛毡纤维')).toBe(mode === 'custom');
        expect(f.db.require<Job>('job', record.jobId!).snapshot.prompt).toBe(record.finalPrompt);
        expect(() => images.create({ ...input, assetType: 'character' })).toThrow(
          expect.objectContaining({ code: 'INVALID_TYPE' }),
        );
      } finally {
        images.dispose();
      }
    }),
);

test('ComfyUI receives the frozen final prompt, including when parameter overrides try to replace it', async () =>
  withContinuousFixture(async (f) => {
    let received: any;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      received = JSON.parse(body);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ prompt_id: 'accepted' }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const jobs = setup(f, `http://127.0.0.1:${(server.address() as any).port}`);
      const asset = f.assets.create({
        projectId: f.project.id,
        type: 'character',
        name: '女孩',
        description: '',
        design: '短发，黄色外套',
        prompt: '',
      });
      const job = jobs.generateAsset({
        assetId: asset.id,
        parameters: { prompt: '不能绕过最终组装', width: 512 },
      });
      expect(job.snapshot.prompt).toContain('项目水墨画风');
      const project = f.projects.workspace(f.video.id).project;
      f.projects.save({ ...project, style: '后来改成的油画' });
      await jobs.tick();
      expect(f.db.require<Job>('job', job.id).status).toBe('queued');
      expect(received.prompt['1'].inputs.text).toBe(job.snapshot.prompt);
      expect(received.prompt['1'].inputs.text).not.toContain('后来改成的油画');
      expect(received.prompt['1'].inputs.text).not.toContain('不能绕过最终组装');
      expect(job.snapshot.parameters?.width).toBe(512);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('complete template prompts remain complete through jobs, image creation and asset copies', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setup(fixture);
    const settings = new SettingsService(fixture.db, fixture.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    const images = new ImageCreationService(fixture.db, fixture.assets, settings, jobs, () => {});
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '头像角色',
      brief: '短发',
      design: '黄色雨衣',
      prompt: '单张头像\n黄色雨衣领口',
    });
    try {
      expect(jobs.generateAsset({ assetId: asset.id }).snapshot.prompt).toBe(
        '单张头像\n黄色雨衣领口',
      );
      const record = images.create({
        projectId: fixture.project.id,
        assetId: asset.id,
        source: 'workflow',
        workflowId: fixture.projects.workspace(fixture.video.id).project.imageWorkflowId,
        prompt: asset.prompt,
        name: asset.name,
        assetType: asset.type,
        size: '1024x1024',
      });
      expect(record.finalPrompt).toBe('单张头像\n黄色雨衣领口');
      const copy = fixture.assets.create({ ...asset, videoId: fixture.video.id });
      expect(copy.design).toBe('黄色雨衣');
      expect(jobs.generateAsset({ assetId: copy.id }).snapshot.prompt).toBe(
        '单张头像\n黄色雨衣领口',
      );
    } finally {
      images.dispose();
    }
  }));

test('extracted descriptions replace stale prompts and generate new versions through current templates', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setup(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '小雨',
      brief: '旧描述',
      design: '保留设定',
      prompt: '旧头像',
    });
    applyExtractedAssets(
      fixture.db,
      fixture.video,
      [{ name: '小雨', type: 'character', brief: '新描述', prompt: '仅主体描述' }],
      [{ rowIndex: 0, assetId: asset.id, expectedRevision: asset.revision, action: 'new_version' }],
      (assetId) => jobs.generateAsset({ assetId }),
    );
    const updated = fixture.db.require<Asset>('asset', asset.id);
    expect(updated.design).toBe('仅主体描述');
    expect(updated.prompt).toBe('');
    const job = fixture.db.list<Job>('job').find((item) => item.assetId === asset.id)!;
    expect(job.snapshot.prompt).toContain('仅主体描述');
    expect(job.snapshot.prompt).not.toContain('旧头像');
    expect(job.snapshot.prompt).not.toContain('保留设定');
    expect(job.snapshot.assetContent).toMatchObject({
      design: '仅主体描述',
      prompt: job.snapshot.prompt,
    });
    expect(job.snapshot.prompt).toBe(
      new AssetTemplateService(fixture.db).buildImagePrompt({
        projectId: asset.projectId,
        assetId: asset.id,
      }),
    );
  }));
