/**
 * 素材提取从共享库挑出本集要用的素材：模型返回 sharedAssetId 的条目只做关联，
 * 不改写共享设定；模型漏挑而剧本提到的共享素材由程序补上；重复确认不会多出副本。
 */
import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import type { Asset } from '../../src/shared/domain';

const SCRIPT = '[00-02s] 森林小路 · 动作镜头\n画面：栗栗捧起金松果，大嘴停在栗栗身旁。';

function authoringWith(
  f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0],
  reply: unknown,
) {
  const settings = { resolveModel: () => ({ provider: {}, model: {} }) } as any;
  const llm = { generate: async () => JSON.stringify(reply) } as any;
  return new AuthoringService(f.db, f.projects, settings, llm);
}

async function sharedCharacter(
  f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0],
  name: string,
) {
  const asset = f.assets.create({
    projectId: f.project.id,
    type: 'character',
    name,
    brief: `${name}的共享设定`,
    prompt: `${name} 参考图`,
  });
  const version = await f.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
  return f.assets.save({ ...asset, adoptedVersionId: version.id });
}

function episodeAssets(f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0]) {
  return f.db
    .list<Asset>('asset', f.project.id)
    .filter((asset) => asset.videoId === f.video.id && !asset.deletedAt);
}

test('模型选用的共享素材确认后关联到本集，引用已采用图片且不改写共享设定', async () =>
  withContinuousFixture(async (f) => {
    const lili = await sharedCharacter(f, '栗栗');
    const author = authoringWith(f, [
      { sharedAssetId: lili.id, name: '栗栗', type: 'character' },
      { name: '金松果', type: 'prop', description: '发光的松果', prompt: '金松果' },
    ]);
    author.save({ videoId: f.video.id, stage: 'script', content: SCRIPT });
    const stage = await author.generate({ videoId: f.video.id, stage: 'assets' });
    expect(stage.content).toEqual(
      expect.arrayContaining([{ sharedAssetId: lili.id, name: '栗栗', type: 'character' }]),
    );
    author.confirm({ videoId: f.video.id, stage: 'assets', assetsStageId: stage.id });
    const linked = episodeAssets(f).find((asset) => asset.name === '栗栗')!;
    expect(linked.sourceAssetVersionId).toBe(lili.adoptedVersionId);
    expect(linked.adoptedVersionId).toBe(lili.adoptedVersionId);
    expect(linked.brief).toBe('栗栗的共享设定');
    expect(f.db.require<Asset>('asset', lili.id)).toMatchObject({
      brief: '栗栗的共享设定',
      revision: lili.revision,
    });
    expect(
      episodeAssets(f)
        .map((asset) => asset.name)
        .sort(),
    ).toEqual(['栗栗', '金松果']);
  }));

test('剧本提到但模型漏挑的共享素材会补进清单；同名新写的条目改为选用共享素材', async () =>
  withContinuousFixture(async (f) => {
    const lili = await sharedCharacter(f, '栗栗');
    const dazui = await sharedCharacter(f, '大嘴');
    await sharedCharacter(f, '没出场的角色');
    const author = authoringWith(f, [
      { name: '大嘴', type: 'character', brief: '模型重写的设定', prompt: '重写' },
      {
        sharedAssetId: 'missing-id',
        name: '金松果',
        type: 'prop',
        description: '松果',
        prompt: '松果',
      },
    ]);
    author.save({ videoId: f.video.id, stage: 'script', content: SCRIPT });
    const stage = await author.generate({ videoId: f.video.id, stage: 'assets' });
    expect(stage.content).toEqual([
      { sharedAssetId: dazui.id, name: '大嘴', type: 'character' },
      { name: '金松果', type: 'prop', description: '松果', prompt: '松果' },
      { sharedAssetId: lili.id, name: '栗栗', type: 'character' },
    ]);
  }));

test('重新提取时沿用本集已有素材：按 id 选用和剧本提到的记为沿用，同名新写条目仍交给用户处理，确认后不改名也不多建', async () =>
  withContinuousFixture(async (f) => {
    const raccoons = f.db.put(
      'asset',
      'episode-raccoons',
      {
        projectId: f.project.id,
        videoId: f.video.id,
        type: 'character',
        name: '浣熊帮',
        brief: '四只浣熊',
        prompt: '浣熊',
      },
      0,
      f.project.id,
    ).data as Asset;
    f.db.put(
      'asset',
      'episode-pinecone',
      {
        projectId: f.project.id,
        videoId: f.video.id,
        type: 'prop',
        name: '金松果',
        description: '发光的松果',
        prompt: '松果',
      },
      0,
      f.project.id,
    );
    f.db.put(
      'asset',
      'episode-road',
      {
        projectId: f.project.id,
        videoId: f.video.id,
        type: 'scene',
        name: '森林小路',
        description: '土路',
        prompt: '土路',
      },
      0,
      f.project.id,
    );
    const author = authoringWith(f, [
      { sharedAssetId: raccoons.id, name: '浣熊帮', type: 'character' },
      { name: '金松果', type: 'prop', description: '模型重写', prompt: '重写' },
    ]);
    author.save({
      videoId: f.video.id,
      stage: 'script',
      content: '[00-02s] 森林小路 · 动作镜头\n画面：浣熊帮扑向金松果。',
    });
    const stage = await author.generate({ videoId: f.video.id, stage: 'assets' });
    expect(stage.content).toEqual([
      { sharedAssetId: raccoons.id, name: '浣熊帮', type: 'character' },
      { name: '金松果', type: 'prop', description: '模型重写', prompt: '重写' },
      { sharedAssetId: 'episode-road', name: '森林小路', type: 'scene' },
    ]);
    author.confirm({
      videoId: f.video.id,
      stage: 'assets',
      assetsStageId: stage.id,
      assetResolutions: [
        {
          rowIndex: 1,
          assetId: 'episode-pinecone',
          expectedRevision: f.db.require<Asset>('asset', 'episode-pinecone').revision,
          action: 'skip',
        },
      ],
    });
    expect(
      episodeAssets(f)
        .map((asset) => asset.name)
        .sort(),
    ).toEqual(['森林小路', '浣熊帮', '金松果']);
    expect(f.db.require<Asset>('asset', 'episode-pinecone').description).toBe('发光的松果');
  }));

test('本集已有共享素材的副本时，模型选用共享原件或副本都只记一条沿用', async () =>
  withContinuousFixture(async (f) => {
    const lili = await sharedCharacter(f, '栗栗');
    const first = authoringWith(f, []);
    first.save({ videoId: f.video.id, stage: 'script', content: SCRIPT });
    const linked = first.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [{ sharedAssetId: lili.id, name: '栗栗', type: 'character' }],
    });
    first.confirm({ videoId: f.video.id, stage: 'assets', assetsStageId: linked.id });
    const copy = episodeAssets(f).find((asset) => asset.name === '栗栗')!;
    const author = authoringWith(f, [
      { sharedAssetId: lili.id, name: '栗栗', type: 'character' },
      { sharedAssetId: copy.id, name: '栗栗', type: 'character' },
    ]);
    const stage = await author.generate({ videoId: f.video.id, stage: 'assets' });
    expect(stage.content).toEqual([{ sharedAssetId: copy.id, name: '栗栗', type: 'character' }]);
  }));

test('重复确认不会为同一个共享素材多建本集副本', async () =>
  withContinuousFixture(async (f) => {
    const lili = await sharedCharacter(f, '栗栗');
    const author = authoringWith(f, []);
    author.save({ videoId: f.video.id, stage: 'script', content: SCRIPT });
    const first = author.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [{ sharedAssetId: lili.id, name: '栗栗', type: 'character' }],
    });
    author.confirm({ videoId: f.video.id, stage: 'assets', assetsStageId: first.id });
    const second = author.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [{ sharedAssetId: lili.id, name: '栗栗', type: 'character' }],
    });
    author.confirm({ videoId: f.video.id, stage: 'assets', assetsStageId: second.id });
    expect(episodeAssets(f).filter((asset) => asset.name === '栗栗')).toHaveLength(1);
  }));
