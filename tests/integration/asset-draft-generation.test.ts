import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { GenerationService } from '../../src/features/jobs/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import type { LlmClient } from '../../src/features/authoring/llm-client';
import type { Asset } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

function setupGeneration(fixture: Fixture) {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  const service = settings.saveComfyService({
    name: 'Draft image service',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  const workflow = new WorkflowService(fixture.db).save({
    name: 'Draft image workflow',
    serviceId: service.id,
    outputType: 'image',
    template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
    outputNodes: ['1'],
  });
  fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
  return new GenerationService(fixture.db, fixture.projects, fixture.assets, settings, () => {});
}

function setupAuthoring(fixture: Fixture, generate: LlmClient['generate']) {
  const settings = new SettingsService(fixture.db, fixture.root, {
    get: () => '',
    set: () => {},
  });
  settings.saveProvider({
    name: 'Draft text service',
    baseUrl: 'http://127.0.0.1:1/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'draft-text', name: 'Draft text', model: 'draft-text', timeoutMs: 1000 }],
  });
  return new AuthoringService(fixture.db, fixture.projects, settings, { generate } as LlmClient);
}

function createAsset(fixture: Fixture) {
  return fixture.assets.create({
    projectId: fixture.project.id,
    type: 'character',
    name: '正式女孩',
    brief: '正式外观',
    design: '正式美术设定',
    prompt: 'Official portrait',
    promptFormat: 'complete',
    templateSelections: {
      design: 'builtin:asset:character:design:v1',
      imagePrompt: 'builtin:asset:character:imagePrompt:v1',
    },
  });
}

function seedDraft(fixture: Fixture, asset: Asset) {
  return fixture.db.put(
    'asset_draft',
    `asset-draft:${asset.id}`,
    {
      assetId: asset.id,
      projectId: asset.projectId,
      content: {
        name: '草稿森林',
        type: 'character' as const,
        brief: '草稿中的发光树林',
        design: '草稿中的蓝色树叶',
        prompt: 'Draft luminous forest',
        promptFormat: 'complete' as const,
        promptDesignRevision: 'draft-design-signature',
      },
    },
    0,
    asset.id,
  ).data;
}

test('episode image submission uses the common draft flow and retains video context', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setupGeneration(fixture);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: '本集角色',
      prompt: '正式提示词',
    });
    const draft = seedDraft(fixture, asset);
    const job = jobs.generateAsset({ assetId: asset.id, draftRevision: draft.revision });
    expect(job.videoId).toBe(fixture.video.id);
    expect(job.snapshot.assetContent).toEqual(draft.content);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));

test('image submission freezes the complete last edit while official content stays unchanged', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setupGeneration(fixture);
    const asset = createAsset(fixture);
    const draft = seedDraft(fixture, asset);
    const job = jobs.generateAsset({ assetId: asset.id, draftRevision: draft.revision });

    expect(job.snapshot.prompt).toBe(draft.content.prompt);
    expect(job.snapshot.description).toBe(draft.content.brief);
    expect(job.snapshot.assetContent).toEqual(draft.content);
    expect(job.sourceRevision).toBe(asset.revision);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);

    fixture.db.put(
      'asset_draft',
      draft.id,
      { ...draft, content: { ...draft.content, name: '后来编辑的名称', prompt: 'Later prompt' } },
      draft.revision,
    );
    const version = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
      job.id,
    );
    expect(version.contentSnapshot).toEqual(draft.content);
    expect(job.snapshot.assetContent?.prompt).toBe('Draft luminous forest');
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));

test('image generation rejects stale draft revisions before creating a task', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setupGeneration(fixture);
    const asset = createAsset(fixture);
    seedDraft(fixture, asset);

    expect(() => jobs.generateAsset({ assetId: asset.id, draftRevision: 0 })).toThrowError(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    expect(fixture.db.list('job', asset.id)).toHaveLength(0);
  }));

test('last edit image generation rejects an empty name before creating a paid task', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setupGeneration(fixture);
    const asset = createAsset(fixture);
    const draft = seedDraft(fixture, asset);
    const unnamed = fixture.db.put(
      'asset_draft',
      draft.id,
      { ...draft, content: { ...draft.content, name: '   ' } },
      draft.revision,
    ).data;

    expect(() =>
      jobs.generateAsset({ assetId: asset.id, draftRevision: unnamed.revision }),
    ).toThrowError(expect.objectContaining({ code: 'INVALID_NAME' }));
    expect(fixture.db.list('job', asset.id)).toHaveLength(0);
  }));

test('legacy generation keeps using official content and also records its content snapshot', async () =>
  withContinuousFixture(async (fixture) => {
    const jobs = setupGeneration(fixture);
    const asset = createAsset(fixture);
    seedDraft(fixture, asset);
    const job = jobs.generateAsset({ assetId: asset.id });

    expect(job.snapshot.prompt).toBe('Official portrait');
    expect(job.snapshot.assetContent).toMatchObject({
      name: '正式女孩',
      type: 'character',
      brief: '正式外观',
      design: '正式美术设定',
      prompt: 'Official portrait',
    });
  }));

test('both AI stages use last edit type and content and save only to the draft', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = createAsset(fixture);
    const draft = seedDraft(fixture, asset);
    const requests: string[] = [];
    const outputs = ['AI 草稿美术设定', 'AI draft image prompt'];
    const authoring = setupAuthoring(fixture, async (_provider, _model, messages) => {
      requests.push(JSON.stringify(messages));
      return outputs.shift()!;
    });
    const design = await authoring.generateAssetStage({
      assetId: asset.id,
      stage: 'design',
      draftRevision: draft.revision,
    });

    expect(design.type).toBe('character');
    expect(design.design).toBe('AI 草稿美术设定');
    expect(design.prompt).toBe(draft.content.prompt);
    expect(requests[0]).toContain('草稿中的发光树林');
    expect(requests[0]).toContain('草稿森林');
    expect(design.templateSelections?.design).toMatch(/^builtin:asset:character:design:v\d+$/);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);

    const savedDraft = fixture.db.require<typeof draft>('asset_draft', draft.id);
    const image = await authoring.generateAssetStage({
      assetId: asset.id,
      stage: 'imagePrompt',
      draftRevision: savedDraft.revision,
    });
    expect(image.design).toBe(design.design);
    expect(image.prompt).toBe('AI draft image prompt');
    expect(image.promptFormat).toBe('complete');
    expect(image.templateSelections?.imagePrompt).toMatch(
      /^builtin:asset:character:imagePrompt:v\d+$/,
    );
    expect(requests[1]).toContain('AI 草稿美术设定');
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
    expect(fixture.db.require<typeof draft>('asset_draft', draft.id).content.prompt).toBe(
      'AI draft image prompt',
    );
    expect(fixture.db.list('asset_authoring_record', asset.id)).toHaveLength(2);
  }));

test('AI results never overwrite a last edit changed while the model was responding', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = createAsset(fixture);
    const draft = seedDraft(fixture, asset);
    const authoring = setupAuthoring(fixture, async () => {
      fixture.db.put(
        'asset_draft',
        draft.id,
        { ...draft, content: { ...draft.content, design: '用户继续修改的草稿' } },
        draft.revision,
      );
      return '较晚返回的 AI 设定';
    });

    await expect(
      authoring.generateAssetStage({
        assetId: asset.id,
        stage: 'design',
        draftRevision: draft.revision,
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(fixture.db.require<typeof draft>('asset_draft', draft.id).content.design).toBe(
      '用户继续修改的草稿',
    );
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
    expect(fixture.db.list('asset_authoring_record', asset.id)).toHaveLength(0);
  }));

test('AI generation rejects an outdated draft before calling the model', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = createAsset(fixture);
    seedDraft(fixture, asset);
    let calls = 0;
    const authoring = setupAuthoring(fixture, async () => {
      calls += 1;
      return '不应请求的设定';
    });

    await expect(
      authoring.generateAssetStage({
        assetId: asset.id,
        stage: 'design',
        draftRevision: 0,
      }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(calls).toBe(0);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));
