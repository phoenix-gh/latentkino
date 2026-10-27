import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { ImageCreationService } from '../../src/features/assets/image-service';
import type { Asset, Job } from '../../src/shared/domain';
import { applyExtractedAssets } from '../../src/features/assets/extraction';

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

test.each([
  { mode: 'inherit', style: '项目水墨画风' },
  { mode: 'custom', style: '毛毡纤维，柔和照明' },
  { mode: 'none', style: '' },
] as const)(
  'asset generation assembles effective $mode style and purpose without rewriting the saved body',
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
          description: body,
          prompt: body,
        });
        const job = jobs.generateAsset({ assetId: asset.id });
        const final = job.snapshot.prompt;
        expect(final.startsWith(style ? `风格：${style}\n\n目的：` : '目的：')).toBe(true);
        expect(final).toContain(`制作${label}参考图`);
        expect(final.endsWith(`\n\n图片提示词：${body}`)).toBe(true);
        expect(job.snapshot.prompts.zh).toBe(final);
        expect(f.db.require<Asset>('asset', asset.id).prompt).toBe(body);
        // A second task must start from the original body, never the assembled output.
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
      prompt: '带有红色封蜡的信封',
    });
    expect(jobs.generateAsset({ assetId: shared.id }).snapshot.prompt).toContain(
      '风格：项目水墨画风',
    );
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
          prompt: '封蜡信封',
        });
        const input = {
          projectId: f.project.id,
          assetId: asset.id,
          source: 'workflow' as const,
          workflowId: f.projects.workspace(f.video.id).project.imageWorkflowId,
          assetType: asset.type,
          name: asset.name,
          prompt: asset.prompt,
          size: '1024x1024',
        };
        const record = images.create(input);
        expect(record.finalPrompt).not.toContain('项目水墨画风');
        expect(record.finalPrompt?.includes('风格：本集毛毡纤维')).toBe(mode === 'custom');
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
        prompt: '短发，黄色外套',
      });
      const job = jobs.generateAsset({
        assetId: asset.id,
        parameters: { prompt: '不能绕过最终组装', width: 512 },
      });
      expect(job.snapshot.prompt).toContain('风格：项目水墨画风');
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
      promptFormat: 'complete',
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
      expect(record.promptFormat).toBe('complete');
      const copy = fixture.assets.create({ ...asset, videoId: fixture.video.id });
      expect(copy.design).toBe('黄色雨衣');
      expect(jobs.generateAsset({ assetId: copy.id }).snapshot.prompt).toBe(
        '单张头像\n黄色雨衣领口',
      );
    } finally {
      images.dispose();
    }
  }));

test('extracted legacy prompt replacement clears a previous complete marker', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '小雨',
      brief: '旧描述',
      design: '保留设定',
      prompt: '旧头像',
      promptFormat: 'complete',
    });
    applyExtractedAssets(
      fixture.db,
      fixture.video,
      [{ name: '小雨', type: 'character', brief: '新描述', prompt: '仅主体描述' }],
      [{ rowIndex: 0, assetId: asset.id, expectedRevision: asset.revision, action: 'overwrite' }],
    );
    const updated = fixture.db.require<Asset>('asset', asset.id);
    expect(updated.promptFormat).toBe('legacy-body');
    expect(updated.design).toBe('保留设定');
  }));
