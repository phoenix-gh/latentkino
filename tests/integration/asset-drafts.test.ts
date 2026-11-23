import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import type { Asset, AssetEditableContent, AssetVersion, Job } from '../../src/shared/domain';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { removeAssetVersion } from '../../src/features/assets/version-removal';
import {
  assetEditableContent,
  assetWithDraft,
  latestAssetCandidate,
} from '../../src/shared/asset-editing';

const imagePath = resolve('tests/fixtures/visuals/forest.png');

test('existing asset types cannot change through official saves, drafts, generation reads or adoption', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '角色',
      prompt: '',
    });
    const service = new AssetDraftService(fixture.db);
    const changedContent: AssetEditableContent = { name: '场景', type: 'scene', prompt: '' };
    expect(() => fixture.assets.save({ ...asset, type: 'scene' })).toThrow(
      expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }),
    );
    expect(() =>
      service.save({ assetId: asset.id, expectedRevision: 0, content: changedContent }),
    ).toThrow(expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }));
    fixture.db.put(
      'asset_draft',
      `asset-draft:${asset.id}`,
      {
        assetId: asset.id,
        projectId: asset.projectId,
        content: changedContent,
      },
      0,
      asset.id,
    );
    expect(() => service.readAsset({ assetId: asset.id })).toThrow(
      expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }),
    );
    const version = await fixture.assets.addVersion(asset.id, imagePath);
    fixture.db.put(
      'asset_version',
      version.id,
      { ...version, contentSnapshot: changedContent },
      version.revision,
    );
    expect(() =>
      service.adopt({ assetId: asset.id, versionId: version.id, expectedRevision: asset.revision }),
    ).toThrow(expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }));
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));

test('draft imports reject an empty snapshot name before reading or copying the image file', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '正式角色',
      prompt: '正式提示词',
    });
    for (const name of ['', '   '])
      await expect(
        fixture.assets.addVersion(
          asset.id,
          resolve(fixture.root, 'missing-import-image.png'),
          undefined,
          { type: 'character', name, prompt: '导入时的草稿提示词' },
        ),
      ).rejects.toMatchObject({ code: 'INVALID_NAME' });
    expect(fixture.db.list('file')).toHaveLength(0);
    expect(fixture.db.list('asset_version', asset.id)).toHaveLength(0);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
  }));

test('imported asset images freeze the supplied draft instead of the official content', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '正式角色',
      brief: '正式简介',
      design: '正式设定',
      prompt: '正式提示词',
    });
    const content: AssetEditableContent = {
      type: 'character',
      name: '编辑中的角色',
      brief: '图片导入时的简介',
      design: '图片导入时的设定',
      prompt: '图片导入时的提示词',
    };
    const importing = fixture.assets.addVersion(asset.id, imagePath, undefined, content);
    content.design = '导入未完成时继续编辑';
    const version = await importing;
    content.design = '导入后继续编辑';
    expect(version.contentSnapshot).toMatchObject({
      name: '编辑中的角色',
      brief: '图片导入时的简介',
      design: '图片导入时的设定',
      prompt: '图片导入时的提示词',
    });
    expect(fixture.db.require<Asset>('asset', asset.id)).toMatchObject({
      name: '正式角色',
      brief: '正式简介',
      design: '正式设定',
      prompt: '正式提示词',
    });
  }));

test('asset drafts restore the last edit without changing official content or identity', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '正式角色',
      brief: '正式简介',
      prompt: '正式提示词',
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    expect(initial).toMatchObject({
      id: `asset-draft:${asset.id}`,
      assetId: asset.id,
      projectId: asset.projectId,
      revision: 0,
      content: { name: '正式角色', brief: '正式简介', prompt: '正式提示词' },
    });
    expect(fixture.db.list('asset_draft')).toHaveLength(0);
    const saved = service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: {
        ...initial.content,
        name: '',
        brief: '最近编辑的简介',
        design: '最近编辑的设定',
        prompt: '最近编辑的提示词',
      },
    });
    expect(new AssetDraftService(fixture.db).get({ assetId: asset.id })).toEqual(saved);
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);
    const merged = service.readAsset({ assetId: asset.id, expectedRevision: saved.revision });
    expect(merged.asset).toMatchObject({
      id: asset.id,
      revision: asset.revision,
      projectId: asset.projectId,
      name: '',
      brief: '最近编辑的简介',
      design: '最近编辑的设定',
      prompt: '最近编辑的提示词',
    });
    expect(merged.draft).toEqual(saved);
  }));

test('stale draft writes and generation reads cannot overwrite a newer edit', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '信封',
      prompt: '原始提示词',
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    const saved = service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: { ...initial.content, description: '另一窗口已修改' },
    });
    expect(() =>
      service.save({ assetId: asset.id, expectedRevision: 0, content: initial.content }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(() => service.readAsset({ assetId: asset.id, expectedRevision: 0 })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    expect(service.get({ assetId: asset.id })).toEqual(saved);
  }));

test('draft validation rejects identity fields, malformed values and incompatible templates', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      prompt: '',
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    const invalidContents = [
      { ...initial.content, id: 'different-asset' },
      { ...initial.content, adoptedVersionId: 'different-version' },
      { ...initial.content, projectId: 'different-project' },
      { ...initial.content, name: 42 },
      { ...initial.content, prompt: null },
      { ...initial.content, design: [] },
      { ...initial.content, type: 'frame' },
      { ...initial.content, templateSelections: null },
    ];
    for (const content of invalidContents)
      expect(() =>
        service.save({
          assetId: asset.id,
          expectedRevision: 0,
          content: content as AssetEditableContent,
        }),
      ).toThrow();
    expect(() =>
      service.save({
        assetId: asset.id,
        expectedRevision: 0,
        content: {
          ...initial.content,
          templateSelections: { design: 'builtin:asset:scene:design:v1' },
        },
      }),
    ).toThrow();
    expect(fixture.db.list('asset_draft')).toHaveLength(0);
  }));

test('episode assets share draft and adoption rules without changing their scope or source', async () =>
  withContinuousFixture(async (fixture) => {
    const source = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '共享信封',
    });
    const sourceImage = await fixture.assets.addVersion(source.id, imagePath);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'prop',
      name: '本集信封',
      sourceAssetVersionId: sourceImage.id,
      adoptedVersionId: sourceImage.id,
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    const saved = service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: { ...initial.content, design: '生成时设定', prompt: '生成时提示词' },
    });
    expect(
      service.readAsset({ assetId: asset.id, expectedRevision: saved.revision }).asset,
    ).toMatchObject({ videoId: fixture.video.id, design: '生成时设定' });
    const image = await fixture.assets.addVersion(asset.id, imagePath, undefined, saved.content);
    const later = service.save({
      assetId: asset.id,
      expectedRevision: saved.revision,
      content: { ...saved.content, design: '稍后继续修改' },
    });
    const adopted = service.adopt({
      assetId: asset.id,
      versionId: image.id,
      expectedRevision: asset.revision,
    });
    expect(adopted).toMatchObject({
      videoId: fixture.video.id,
      sourceAssetVersionId: sourceImage.id,
      adoptedVersionId: image.id,
      design: '生成时设定',
    });
    expect(service.get({ assetId: asset.id })).toEqual(later);
    expect(fixture.db.require<Asset>('asset', source.id)).toEqual(source);
  }));

test('drafts are unavailable for frames and deleted assets', async () =>
  withContinuousFixture(async (fixture) => {
    const service = new AssetDraftService(fixture.db);
    const frame = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'frame',
      name: '尾帧',
    });
    const removed = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '已删除场景',
    });
    fixture.assets.remove({ assetId: removed.id, revision: removed.revision });
    for (const asset of [frame, removed])
      expect(() => service.get({ assetId: asset.id })).toThrow();
  }));

test('draft merges normalize summary fields and never copy content identity into the asset', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '小雨',
      brief: '原简介',
      prompt: '原提示词',
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    const saved = service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: {
        ...initial.content,
        type: 'scene',
        brief: undefined,
        description: '森林小屋',
        templateSelections: undefined,
      },
    });
    const draft = {
      ...saved,
      content: { ...saved.content, id: 'forged', adoptedVersionId: 'forged' },
    };
    const merged = assetWithDraft(asset, draft);
    expect(merged.id).toBe(asset.id);
    expect(merged.adoptedVersionId).toBeUndefined();
    expect(merged.type).toBe('scene');
    expect(merged.description).toBe('森林小屋');
    expect(merged.brief).toBeUndefined();
    expect(assetEditableContent(merged)).not.toHaveProperty('id');
  }));

test('generated asset versions freeze their submitted job content and preserve old jobs without snapshots', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '森林',
      description: '正式场景描述',
      prompt: '正式提示词',
    });
    const file = await fixture.assets.media.importFile(imagePath);
    const content: AssetEditableContent = {
      type: 'scene',
      name: '森林',
      description: '任务提交时的描述',
      design: '任务提交时的设定',
      prompt: '任务提交时的原始提示词',
    };
    const job = fixture.db.put(
      'job',
      'frozen-asset-job',
      {
        assetId: asset.id,
        projectId: asset.projectId,
        status: 'running',
        snapshot: { assetContent: content },
      },
      0,
      asset.id,
    ).data;
    fixture.assets.save({ ...asset, description: '任务完成前正式内容已改变' });
    const version = fixture.assets.addFileVersion(asset.id, file.id, job.id);
    expect(version.contentSnapshot).toMatchObject({
      description: '任务提交时的描述',
      design: '任务提交时的设定',
      prompt: '任务提交时的原始提示词',
    });
    content.design = '提交后继续改写';
    expect(
      fixture.db.require<AssetVersion>('asset_version', version.id).contentSnapshot?.design,
    ).toBe('任务提交时的设定');
    const oldJob = fixture.db.put(
      'job',
      'legacy-asset-job',
      { assetId: asset.id, projectId: asset.projectId, status: 'succeeded', snapshot: {} },
      0,
      asset.id,
    ).data;
    expect(
      fixture.assets.addFileVersion(asset.id, file.id, oldJob.id).contentSnapshot,
    ).toBeUndefined();
  }));

test('adoption commits the image snapshot while preserving edits made after generation', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '正式角色',
      brief: '正式简介',
      prompt: '正式提示词',
    });
    const service = new AssetDraftService(fixture.db);
    const initial = service.get({ assetId: asset.id });
    const generationDraft = service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: {
        ...initial.content,
        name: '图片中的角色',
        brief: '生成时简介',
        design: '生成时设定',
        prompt: '生成时提示词',
      },
    });
    const version = await fixture.assets.addVersion(
      asset.id,
      imagePath,
      undefined,
      generationDraft.content,
    );
    const laterDraft = service.save({
      assetId: asset.id,
      expectedRevision: generationDraft.revision,
      content: { ...generationDraft.content, prompt: '生成以后继续修改的提示词' },
    });
    const adopted = service.adopt({
      assetId: asset.id,
      versionId: version.id,
      expectedRevision: asset.revision,
    });
    expect(adopted).toMatchObject({
      adoptedVersionId: version.id,
      name: '图片中的角色',
      brief: '生成时简介',
      design: '生成时设定',
      prompt: '生成时提示词',
    });
    expect(service.get({ assetId: asset.id })).toEqual(laterDraft);
    expect(() =>
      service.adopt({
        assetId: asset.id,
        versionId: version.id,
        expectedRevision: asset.revision,
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  }));

test('adoption accepts any valid history version and rejects foreign, incomplete and failed candidates', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '信封',
      prompt: '正式提示词',
    });
    const other = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '其他素材',
    });
    const service = new AssetDraftService(fixture.db);
    const old = await fixture.assets.addVersion(asset.id, imagePath);
    const latest = await fixture.assets.addVersion(asset.id, imagePath);
    const foreign = await fixture.assets.addVersion(other.id, imagePath);
    const failedJob = fixture.db.put(
      'job',
      'failed-asset-job',
      { assetId: asset.id, projectId: asset.projectId, status: 'failed', snapshot: {} },
      0,
      asset.id,
    ).data;
    const failed = fixture.assets.addFileVersion(asset.id, latest.fileId, failedJob.id);
    const runningJob = fixture.db.put(
      'job',
      'running-asset-job',
      { assetId: asset.id, projectId: asset.projectId, status: 'running', snapshot: {} },
      0,
      asset.id,
    ).data;
    const incomplete = fixture.assets.addFileVersion(asset.id, latest.fileId, runningJob.id);
    for (const version of [foreign, failed, incomplete])
      expect(() =>
        service.adopt({
          assetId: asset.id,
          versionId: version.id,
          expectedRevision: asset.revision,
        }),
      ).toThrow();
    expect(fixture.db.require<Asset>('asset', asset.id)).toEqual(asset);

    // 可以先采纳较早的历史版本，再切换到最新版本，也可再切回旧版本。
    const adoptedOld = service.adopt({
      assetId: asset.id,
      versionId: old.id,
      expectedRevision: asset.revision,
    });
    expect(adoptedOld.adoptedVersionId).toBe(old.id);
    const adoptedLatest = service.adopt({
      assetId: asset.id,
      versionId: latest.id,
      expectedRevision: adoptedOld.revision,
    });
    expect(adoptedLatest.adoptedVersionId).toBe(latest.id);

    // 已采纳版本不能删除；未采纳的历史版本可以彻底删除，且不再被引用时清理孤立文件。
    await expect(
      removeAssetVersion(fixture.db, { assetId: asset.id, versionId: latest.id }),
    ).rejects.toThrow('已采纳的版本不能删除');
    await expect(
      removeAssetVersion(fixture.db, { assetId: asset.id, versionId: foreign.id }),
    ).rejects.toThrow('只能删除属于当前素材的历史版本');
    await removeAssetVersion(fixture.db, { assetId: asset.id, versionId: old.id });
    expect(fixture.db.get('asset_version', old.id)).toBeUndefined();
    expect(fixture.db.get('file', old.fileId)).toBeUndefined();
    expect(fixture.db.get('asset_version', latest.id)).toBeDefined();
  }));

test('legacy image adoption changes only the image and keeps official content', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '正式场景',
      description: '正式场景描述',
      design: '正式设定',
      prompt: '正式提示词',
    });
    const file = await fixture.assets.media.importFile(imagePath);
    const legacy = fixture.db.put(
      'asset_version',
      'legacy-asset-image',
      { assetId: asset.id, projectId: asset.projectId, fileId: file.id },
      0,
      asset.id,
    ).data;
    const adopted = new AssetDraftService(fixture.db).adopt({
      assetId: asset.id,
      versionId: legacy.id,
      expectedRevision: asset.revision,
    });
    expect(adopted).toMatchObject({
      adoptedVersionId: legacy.id,
      name: '正式场景',
      description: '正式场景描述',
      design: '正式设定',
      prompt: '正式提示词',
    });
  }));

test('latest image selection excludes failed or missing job receipts and retains adopted legacy images', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '森林',
      prompt: '',
    });
    const imported = await fixture.assets.addVersion(asset.id, imagePath);
    const successful = { ...imported, id: 'successful-image', sourceJobId: 'successful-job' };
    const failed = { ...imported, id: 'failed-image', sourceJobId: 'failed-job' };
    const missing = { ...imported, id: 'missing-image', sourceJobId: 'missing-job' };
    const jobs = [
      { id: 'successful-job', status: 'succeeded', assetId: asset.id, projectId: asset.projectId },
      { id: 'failed-job', status: 'failed', assetId: asset.id, projectId: asset.projectId },
    ] as Job[];
    expect(latestAssetCandidate(asset, [imported, successful, failed, missing], jobs)?.id).toBe(
      'successful-image',
    );
    expect(latestAssetCandidate(asset, [missing], jobs)).toBeUndefined();
    expect(
      latestAssetCandidate({ ...asset, adoptedVersionId: missing.id }, [missing], jobs)?.id,
    ).toBe(missing.id);
  }));

test('asset listings include workflow trial receipts referenced by saved images for candidate selection', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '红封蜡信封',
      prompt: '正式提示词',
    });
    const trial = fixture.db.put(
      'job',
      'asset-image-workflow-trial',
      { projectId: asset.projectId, status: 'succeeded', snapshot: {}, resultIds: [] },
      0,
      asset.projectId,
    ).data;
    fixture.db.put(
      'job',
      'unrelated-workflow-trial',
      { projectId: asset.projectId, status: 'succeeded', snapshot: {}, resultIds: [] },
      0,
      asset.projectId,
    );
    const version = await fixture.assets.addVersion(asset.id, imagePath, trial.id);
    const library = fixture.assets.list(asset.projectId);
    expect(library.jobs.map((job) => job.id)).toEqual([trial.id]);
    expect(latestAssetCandidate(asset, library.versions, library.jobs)?.id).toBe(version.id);
  }));

test('clearing optional draft fields stays cleared after restoring against populated official content', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '  保留名称空格  ',
      prompt: '',
      design: '已有设定',
      templateSelections: { design: 'builtin:asset:character:design:v1' },
    });
    const service = new AssetDraftService(fixture.db);
    const draft = service.get({ assetId: asset.id });
    service.save({
      assetId: asset.id,
      expectedRevision: 0,
      content: {
        ...draft.content,
        design: undefined,
        templateSelections: undefined,
      },
    });
    const restored = service.readAsset({ assetId: asset.id }).asset;
    expect(restored.name).toBe('  保留名称空格  ');
    expect(restored.design).toBeUndefined();
    expect(restored.templateSelections).toBeUndefined();
  }));

test('draft normalization remains stable for autosave when template choices were edited in a different order', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      prompt: '',
    });
    const service = new AssetDraftService(fixture.db);
    const content = assetEditableContent({
      ...asset,
      templateSelections: {
        imagePrompt: 'builtin:asset:character:imagePrompt:v1',
        design: 'builtin:asset:character:design:v1',
      },
    });
    const saved = service.save({ assetId: asset.id, expectedRevision: 0, content });
    expect(JSON.stringify(saved.content)).toBe(JSON.stringify(content));
    expect(JSON.stringify(service.get({ assetId: asset.id }).content)).toBe(
      JSON.stringify(content),
    );
  }));
