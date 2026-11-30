import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { AgentAssetService } from '../../src/features/agent/asset-service';

const cleanup: (() => void)[] = [];

afterEach(() => {
  cleanup.splice(0).forEach((action) => action());
});

/** 最小有效 1x1 PNG，用于需要真实图片探测的参考图导入测试。 */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-agent-assets-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const assets = new AssetService(db, join(root, 'media'));
  const drafts = new AssetDraftService(db);
  const events: unknown[] = [];
  const service = new AgentAssetService(db, projects, assets, drafts, (event) =>
    events.push(event),
  );
  const project = projects.create({
    name: '都市短剧项目',
    style: '写实电影感，冷暖对比灯光',
  });
  const video = projects.createVideo({
    projectId: project.id,
    title: '第 1 集 雨夜重逢',
    brief: '雨夜街头意外重逢',
  });
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, db, projects, assets, drafts, service, project, video, events };
}

test('lists projects, videos and video script context', () => {
  const { db, service, project, video } = fixture();
  db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'script',
      content: '雨夜街头，女主回头。',
      status: 'confirmed',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  expect(service.listProjects()).toEqual([
    expect.objectContaining({
      id: project.id,
      name: '都市短剧项目',
      style: '写实电影感，冷暖对比灯光',
    }),
  ]);
  expect(service.listVideos({ projectId: project.id })).toEqual([
    expect.objectContaining({ id: video.id, title: '第 1 集 雨夜重逢' }),
  ]);
  const context = service.getVideoContext({ videoId: video.id });
  expect(context.project.style).toBe('写实电影感，冷暖对比灯光');
  expect(context.stages.script.content).toBe('雨夜街头，女主回头。');
});

test('creates shared and episode assets, updates drafts with optimistic locking, and promotes to shared', () => {
  const { service, project, video, events } = fixture();
  const compositions = service.listCompositions({ assetType: 'character', videoId: video.id });
  expect(compositions.options.length).toBeGreaterThan(0);
  const chosenComposition = compositions.options[0].id;

  const sharedHero = service.createAsset({
    projectId: project.id,
    type: 'character',
    name: '林晚',
    summary: '26 岁建筑师，冷静克制',
    design: '黑色长风衣，齐肩微卷黑发',
    prompt: '写实电影感，年轻女性建筑师',
    traits: '说话语速平稳，习惯轻推眼镜',
    composition: chosenComposition,
  });
  expect(sharedHero.scope).toBe('shared');

  const episodeProp = service.createAsset({
    projectId: project.id,
    videoId: video.id,
    type: 'prop',
    name: '透明长柄伞',
    summary: '雨夜场景使用的透明雨伞',
  });
  expect(episodeProp.scope).toBe('episode');

  // 项目级列表只返回共享素材；视频级列表同时返回本集素材和同项目其他共享素材。
  const projectList = service.listAssets({ projectId: project.id });
  expect(projectList.scope).toBe('project');
  if (projectList.scope !== 'project') throw new Error('expected project scope');
  expect(projectList.assets.map((item) => item.name)).toEqual(['林晚']);

  const videoList = service.listAssets({ projectId: project.id, videoId: video.id });
  expect(videoList.scope).toBe('video');
  if (videoList.scope !== 'video') throw new Error('expected video scope');
  expect(videoList.episodeAssets.map((item) => item.name)).toEqual(['透明长柄伞']);
  expect(videoList.sharedAssets.map((item) => item.name)).toEqual(['林晚']);

  // 修改草稿只覆盖传入字段，不覆盖未传字段，并校验 expectedRevision。
  const before = service.getAsset({ assetId: sharedHero.assetId });
  expect(before.draft?.revision).toBe(0);
  expect(before.asset.traits).toBe('说话语速平稳，习惯轻推眼镜');

  const savedDraft = service.saveAssetDraft({
    assetId: sharedHero.assetId,
    expectedRevision: 0,
    prompt: '写实电影感，年轻女性建筑师，雨夜霓虹反光',
    composition: 'none',
  });
  expect(savedDraft.draftRevision).toBe(1);
  expect(savedDraft.name).toBe('林晚');
  expect(savedDraft.design).toBe('黑色长风衣，齐肩微卷黑发');
  expect(savedDraft.templateSelections?.composition).toBe('none');
  expect(events).toContainEqual({ type: 'asset.draft.updated', entityId: sharedHero.assetId });

  expect(() =>
    service.saveAssetDraft({
      assetId: sharedHero.assetId,
      expectedRevision: 0,
      prompt: '过期版本写入',
    }),
  ).toThrow('已在其他位置更新');

  // 本集素材升级为共享后，仍保留在原视频的 episodeAssets 中，同时出现在项目共享列表中。
  const shared = service.shareAsset({
    assetId: episodeProp.assetId,
    expectedRevision: episodeProp.revision,
  });
  expect(shared).toMatchObject({ scope: 'shared', originVideoId: video.id });
  const sharedProjectList = service.listAssets({ projectId: project.id });
  if (sharedProjectList.scope !== 'project') throw new Error('expected project scope');
  expect(sharedProjectList.assets.map((item) => item.name)).toContain('透明长柄伞');
  const sharedVideoList = service.listAssets({ projectId: project.id, videoId: video.id });
  if (sharedVideoList.scope !== 'video') throw new Error('expected video scope');
  expect(sharedVideoList.episodeAssets.map((item) => item.name)).toContain('透明长柄伞');
});

test('updates character traits and default voice, and imports candidate and reference images', async () => {
  const { root, db, assets, service, project } = fixture();
  const character = service.createAsset({
    projectId: project.id,
    type: 'character',
    name: '顾沉',
  });
  const voice = db.put(
    'asset',
    randomUUID(),
    { projectId: project.id, type: 'voice', name: '低沉男声', prompt: '' },
    0,
    project.id,
  ).data;

  const profiled = service.updateCharacterProfile({
    assetId: character.assetId,
    expectedRevision: character.revision,
    traits: '低沉克制，略带沙哑',
    defaultVoiceAssetId: voice.id,
  });
  expect(profiled).toMatchObject({
    traits: '低沉克制，略带沙哑',
    defaultVoiceAssetId: voice.id,
  });

  // 导入图片为候选版本和项目参考图，并将参考图挂到草稿上。
  const imagePath = join(root, 'hero.png');
  writeFileSync(imagePath, TINY_PNG);

  const importedVersion = await service.importAssetImage({
    target: 'version',
    assetId: character.assetId,
    path: imagePath,
  });
  expect(importedVersion.target).toBe('version');

  const detail = service.getAsset({ assetId: character.assetId });
  expect(detail.versions).toHaveLength(1);
  expect(detail.previewFiles).toHaveLength(1);
  expect(detail.previewFiles[0].fileId).toBe(importedVersion.fileId);

  // agent 采用刚才导入的版本，验证乐观锁和采用结果。
  if (importedVersion.target === 'version') {
    expect(() =>
      service.adoptAssetVersion({
        assetId: character.assetId,
        versionId: importedVersion.versionId,
        expectedRevision: detail.asset.revision + 99,
      }),
    ).toThrow(/刷新/);
    const adopted = service.adoptAssetVersion({
      assetId: character.assetId,
      versionId: importedVersion.versionId,
    });
    expect(adopted.adoptedVersionId).toBe(importedVersion.versionId);
    expect(adopted.adoptedFileId).toBe(importedVersion.fileId);
    const afterAdopt = service.getAsset({ assetId: character.assetId });
    expect(afterAdopt.asset.adoptedVersionId).toBe(importedVersion.versionId);
    expect(afterAdopt.versions[0].isAdopted).toBe(true);
  }

  const importedRef = await service.importAssetImage({
    target: 'reference',
    projectId: project.id,
    paths: [imagePath],
  });
  expect(importedRef.target).toBe('reference');
  if (importedRef.target === 'reference') {
    const draft = service.saveAssetDraft({
      assetId: character.assetId,
      expectedRevision: 0,
      referenceImageIds: [importedRef.referenceImages[0].id],
    });
    expect(draft.draftRevision).toBe(1);
    const updatedDetail = service.getAsset({ assetId: character.assetId });
    expect(updatedDetail.draft?.referenceImages).toHaveLength(1);
    expect(assets.media.resolve(importedRef.referenceImages[0].fileId)).toBeTruthy();
  }
});
