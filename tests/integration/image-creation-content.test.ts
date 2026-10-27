import { expect, test, vi } from 'vitest';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ImageCreationService } from '../../src/features/assets/image-service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { WorkflowService } from '../../src/features/workflows/service';
import type { ImageCreation, ImageCreationInput } from '../../src/features/assets/image-types';
import type { Asset, AssetVersion, Job } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

function setup(fixture: Fixture, baseUrl = 'http://127.0.0.1:1') {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  const provider = settings.saveProvider({
    name: '图片服务',
    baseUrl,
    headers: [],
    models: [],
    enabled: true,
  });
  const jobs = new GenerationService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    settings,
    () => {},
  );
  const images = new ImageCreationService(fixture.db, fixture.assets, settings, jobs, () => {});
  const input: ImageCreationInput = {
    projectId: fixture.project.id,
    source: 'openai',
    providerId: provider.id,
    model: 'image-model',
    prompt: '已经组装的完整图片要求',
    promptFormat: 'complete',
    name: '生成时的角色',
    assetType: 'character',
    size: '1024x1024',
    brief: '生成时的简单描述',
    design: '生成时的画面描述',
    templateSelections: {
      design: 'builtin:asset:character:design:v1',
      imagePrompt: 'builtin:asset:character:imagePrompt:v1',
    },
    promptDesignRevision: 'generation-design',
  };
  return { settings, jobs, images, input };
}

test('API image creation freezes its editable content at submission and saves that content with its image', async () =>
  withContinuousFixture(async (fixture) => {
    const requests: unknown[] = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body));
      response.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    await new Promise<void>((complete) => server.listen(0, '127.0.0.1', complete));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('没有取得测试服务端口。');
    const context = setup(fixture, `http://127.0.0.1:${address.port}`);
    try {
      const creation = context.images.create(context.input);
      context.input.brief = '生成后继续输入的简单描述';
      context.input.design = '生成后继续输入的画面描述';
      context.input.templateSelections!.imagePrompt =
        'builtin:asset:character:imagePrompt:portrait:v1';
      expect(creation.contentSnapshot).toMatchObject({
        name: '生成时的角色',
        type: 'character',
        brief: '生成时的简单描述',
        design: '生成时的画面描述',
        prompt: '已经组装的完整图片要求',
        promptFormat: 'complete',
        promptDesignRevision: 'generation-design',
        templateSelections: {
          design: 'builtin:asset:character:design:v1',
          imagePrompt: 'builtin:asset:character:imagePrompt:v1',
        },
      });
      expect(fixture.db.list('asset')).toHaveLength(0);
      await vi.waitFor(
        () => expect(context.images.list(fixture.project.id)[0].status).toBe('succeeded'),
        { timeout: 10000 },
      );
      const completed = context.images.list(fixture.project.id)[0];
      const version = context.images.save({
        creationId: creation.id,
        fileId: completed.fileIds[0],
      }) as AssetVersion;
      const asset = fixture.db.require<Asset>('asset', version.assetId);
      expect(asset).toMatchObject({
        name: '生成时的角色',
        brief: '生成时的简单描述',
        design: '生成时的画面描述',
        prompt: '已经组装的完整图片要求',
        promptFormat: 'complete',
        promptDesignRevision: 'generation-design',
        templateSelections: {
          design: 'builtin:asset:character:design:v1',
          imagePrompt: 'builtin:asset:character:imagePrompt:v1',
        },
      });
      expect(version.contentSnapshot).toEqual(creation.contentSnapshot);
      expect(
        context.images.save({ creationId: creation.id, fileId: completed.fileIds[0] }),
      ).toEqual(version);
      expect(fixture.db.list('asset_version', asset.id)).toHaveLength(1);
      expect(requests).toEqual([
        { model: 'image-model', prompt: '已经组装的完整图片要求', n: 1, size: '1024x1024' },
      ]);
    } finally {
      context.images.dispose();
      context.jobs.stop();
      server.closeAllConnections();
      await new Promise<void>((complete) => server.close(() => complete()));
    }
  }));

test('workflow creations freeze the same content on their job and ignore later official edits when saved', async () =>
  withContinuousFixture(async (fixture) => {
    const context = setup(fixture);
    try {
      const service = context.settings.saveComfyService({
        name: '图片工作流服务',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
      });
      const workflow = new WorkflowService(fixture.db).save({
        name: '图片工作流',
        serviceId: service.id,
        outputType: 'image',
        template: { '1': { class_type: 'SaveImage', inputs: {} } },
        mappings: [],
        outputNodes: ['1'],
      });
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        type: 'character',
        name: '正式角色',
        brief: '正式简单描述',
        design: '正式画面描述',
        prompt: '正式提示词',
      });
      const creation = context.images.create({
        ...context.input,
        assetId: asset.id,
        source: 'workflow',
        workflowId: workflow.id,
      });
      const job = fixture.db.require<Job>('job', creation.jobId!);
      expect(job.snapshot.assetContent).toMatchObject({
        name: '生成时的角色',
        brief: '生成时的简单描述',
        design: '生成时的画面描述',
        prompt: '已经组装的完整图片要求',
        promptFormat: 'complete',
      });
      expect(job.snapshot.assetContent).toEqual(creation.contentSnapshot);
      const edited = fixture.assets.save({ ...asset, design: '生成期间修改后的正式设定' });
      const file = await fixture.assets.media.importFile(
        resolve('tests/fixtures/visuals/forest.png'),
      );
      fixture.db.put(
        'result',
        randomUUID(),
        { fileId: file.id, projectId: fixture.project.id, jobId: job.id },
        0,
        job.id,
      );
      fixture.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
      const version = context.images.save({
        creationId: creation.id,
        fileId: file.id,
      }) as AssetVersion;
      expect(version.contentSnapshot).toEqual(creation.contentSnapshot);
      expect(version.contentSnapshot?.design).toBe('生成时的画面描述');
      expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(edited);
      expect(version.sourceJobId).toBe(job.id);
    } finally {
      context.images.dispose();
      context.jobs.stop();
    }
  }));

test.each([false, true])(
  'old image records still save without fabricated content snapshots (existing asset: %s)',
  async (existingAsset) =>
    withContinuousFixture(async (fixture) => {
      const context = setup(fixture);
      try {
        const asset = existingAsset
          ? fixture.assets.create({
              projectId: fixture.project.id,
              type: 'scene',
              name: '现有场景',
              description: '保存时才出现的正式描述',
              design: '保存时才出现的正式设定',
              prompt: '保存时才出现的正式提示词',
            })
          : undefined;
        const file = await fixture.assets.media.importFile(
          resolve('tests/fixtures/visuals/forest.png'),
        );
        const record = fixture.db.put(
          'image_creation',
          randomUUID(),
          {
            projectId: fixture.project.id,
            assetId: asset?.id,
            source: 'openai',
            name: '旧场景',
            assetType: 'scene',
            prompt: '旧任务的提示词',
            size: '1024x1024',
            status: 'succeeded',
            fileIds: [file.id],
            saved: {},
          },
          0,
          fixture.project.id,
        ).data;
        const version = context.images.save({
          creationId: record.id,
          fileId: file.id,
        }) as AssetVersion;
        expect(version.contentSnapshot).toBeUndefined();
        expect(
          fixture.db.require<ImageCreation>('image_creation', record.id).contentSnapshot,
        ).toBeUndefined();
        if (asset) expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
        else
          expect(fixture.db.require<Asset>('asset', version.assetId)).toMatchObject({
            name: '旧场景',
            prompt: '旧任务的提示词',
          });
        expect(
          (context.images.save({ creationId: record.id, fileId: file.id }) as AssetVersion).id,
        ).toBe(version.id);
      } finally {
        context.images.dispose();
        context.jobs.stop();
      }
    }),
);

test('version creation distinguishes the old three-argument default from explicitly omitted snapshots', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '信封',
      description: '正式描述',
      prompt: '正式提示词',
    });
    const file = await fixture.assets.media.importFile(
      resolve('tests/fixtures/visuals/forest.png'),
    );
    expect(fixture.assets.addFileVersion(asset.id, file.id).contentSnapshot).toMatchObject({
      name: '信封',
      description: '正式描述',
      prompt: '正式提示词',
    });
    expect(
      fixture.assets.addFileVersion(asset.id, file.id, undefined, null).contentSnapshot,
    ).toBeUndefined();
    const job = fixture.db.put(
      'job',
      randomUUID(),
      {
        projectId: fixture.project.id,
        assetId: asset.id,
        status: 'succeeded',
        snapshot: {
          assetContent: { type: 'prop', name: '任务中的信封', prompt: '任务提交时提示词' },
        },
      },
      0,
      asset.id,
    ).data;
    expect(
      fixture.assets.addFileVersion(asset.id, file.id, job.id, null).contentSnapshot,
    ).toMatchObject({ name: '任务中的信封', prompt: '任务提交时提示词' });
  }));

test('existing-asset image creation rejects wrong projects and types before creating any task', async () =>
  withContinuousFixture(async (fixture) => {
    const context = setup(fixture);
    try {
      const asset = fixture.assets.create({
        projectId: fixture.project.id,
        type: 'character',
        name: '正式角色',
      });
      const otherProject = fixture.projects.create({ name: '另一个项目' });
      expect(() =>
        context.images.create({
          ...context.input,
          projectId: otherProject.id,
          assetId: asset.id,
        }),
      ).toThrow(expect.objectContaining({ code: 'PROJECT_MISMATCH' }));
      expect(() =>
        context.images.create({
          ...context.input,
          assetId: asset.id,
          assetType: 'scene',
        }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_TYPE' }));
      expect(fixture.db.list('image_creation')).toHaveLength(0);
      expect(fixture.db.list('job')).toHaveLength(0);
      expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
    } finally {
      context.images.dispose();
      context.jobs.stop();
    }
  }));
