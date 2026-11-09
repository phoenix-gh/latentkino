import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { KeyframeService } from '../../src/features/storyboard/keyframe-service';
import type { BoardShot } from '../../src/features/storyboard/types';
import type { Asset, AssetVersion, Segment, Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;
let projects: ProjectService;
let assets: AssetService;
let storyboard: StoryboardService;
let keyframes: KeyframeService;
let projectId: string;
let source: Video;
let target: Video;

const revision = (video: Video) => db.require<Video>('video', video.id).revision;
const board = (video: Video) => storyboard.get({ videoId: video.id });

async function imageVersion(assetId: string) {
  const path = join(root, randomUUID() + '.png');
  writeFileSync(
    path,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8xQAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  return assets.addVersion(assetId, path);
}

/** 一个带图片并已采用的素材；videoId 为空时是项目共享素材。 */
async function adoptedAsset(name: string, videoId?: string) {
  const asset = assets.create({ projectId, videoId, type: 'character', name });
  const version = await imageVersion(asset.id);
  assets.save({
    ...db.require<Asset>('asset', asset.id),
    adoptedVersionId: version.id,
  });
  return version;
}

/** 在视频的分镜阶段写入规划结果，返回读出的分镜段。 */
function planBoard(video: Video, titles: string[]): BoardShot[] {
  db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'storyboard',
      content: titles.map((title) => ({
        title,
        description: `${title} 简述`,
        seconds: 5,
        shots: [
          { start: 0, end: 2, text: `${title} 第一镜` },
          { start: 2, end: 5, text: `${title} 第二镜` },
        ],
      })),
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  return board(video).shots;
}

/** 改写来源视频里的一个分镜段（引用、文字等），按正常保存流程写入。 */
function saveShot(video: Video, shotId: string, patch: Partial<BoardShot>) {
  const shots = board(video).shots.map((shot) =>
    shot.id === shotId ? { ...shot, ...patch } : shot,
  );
  return storyboard
    .save({ videoId: video.id, shots, expectedRevision: revision(video) })
    .shots.find((shot) => shot.id === shotId)!;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-shot-copy-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
  assets = new AssetService(db, join(root, 'media'));
  projectId = projects.create({ name: 'Project' }).id;
  source = projects.createVideo({ projectId, title: 'EP01' });
  target = projects.createVideo({ projectId, title: 'EP02' });
  storyboard = new StoryboardService(
    db,
    projects,
    assets,
    { resolveModel: () => ({ provider: {}, model: {} }) } as any,
    { generate: vi.fn() } as any,
    { generateAsset: vi.fn() },
  );
  keyframes = new KeyframeService(db, storyboard, assets, { extract: vi.fn() });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('copies the text into the chosen position of another video and syncs its segment', () => {
  const [door] = planBoard(source, ['Door']);
  saveShot(source, door.id, { transition: '切到森林', ambience: '鸟鸣', roll: 'b-roll' });
  planBoard(target, ['Start', 'End']);

  const result = storyboard.copyShot({
    videoId: source.id,
    shotId: door.id,
    targetVideoId: target.id,
    position: 1,
  });

  const shots = result.storyboard.shots;
  expect(shots.map((shot) => shot.title)).toEqual(['Start', 'Door', 'End']);
  expect(shots.map((shot) => shot.order)).toEqual([0, 1, 2]);
  const copy = shots[1];
  expect(copy.id).toBe(result.shotId);
  expect(copy.id).not.toBe(door.id);
  expect(copy).toMatchObject({
    videoId: target.id,
    description: 'Door 简述',
    transition: '切到森林',
    ambience: '鸟鸣',
    seconds: 5,
    roll: 'b-roll',
  });
  expect(copy.shots.map((beat) => beat.text)).toEqual(['Door 第一镜', 'Door 第二镜']);
  // 目标视频按新分镜段同步出视频段落，分镜阶段回到待确认。
  const segments = db
    .list<Segment>('segment', target.id)
    .filter((segment) => segment.active)
    .sort((left, right) => left.order - right.order);
  expect(segments.map((segment) => segment.planSource?.boardShotId)).toEqual(
    shots.map((shot) => shot.id),
  );
  expect(db.require<Video>('video', target.id).stageStates.storyboard).toBe('pending_confirmation');
  // 来源视频不变。
  expect(board(source).shots.map((shot) => shot.title)).toEqual(['Door']);
});

test('keeps shared references, maps episode references by name and drops the rest', async () => {
  const shared = await adoptedAsset('Forest');
  const sourceLily = await adoptedAsset('Lily', source.id);
  const sourceMax = await adoptedAsset('Max', source.id);
  const targetLily = await adoptedAsset('Lily', target.id);
  const [door] = planBoard(source, ['Door']);
  saveShot(source, door.id, {
    referenceVersionIds: [shared.id, sourceLily.id, sourceMax.id],
    referenceRetention: { [sourceLily.id]: { level: 'partially_preserved' } },
    description: `@[Lily](${sourceLily.id}) 和 @[Max](${sourceMax.id}) 走进 @[Forest](${shared.id})`,
  });

  const { storyboard: state, shotId } = storyboard.copyShot({
    videoId: source.id,
    shotId: door.id,
    targetVideoId: target.id,
    position: 0,
  });
  const copy = state.shots.find((shot) => shot.id === shotId)!;

  expect(copy.referenceVersionIds).toEqual([shared.id, targetLily.id]);
  expect(copy.description).toBe(`@[Lily](${targetLily.id}) 和 Max 走进 @[Forest](${shared.id})`);
  expect(Object.keys(copy.referenceRetention ?? {})).toEqual([targetLily.id]);
  // 目标视频没有 Max：显示为缺失素材。
  expect(copy.missingAssetNames).toEqual(['Max']);
});

test('copies adopted grid and keyframe images as the target video’s own assets', async () => {
  const [door] = planBoard(source, ['Door']);
  // 宫格故事板：生成素材、导入一版并采用。
  const grid = storyboard.imageAsset({
    videoId: source.id,
    shotId: door.id,
    expectedRevision: revision(source),
  });
  const gridVersion = await imageVersion(grid.id);
  storyboard.adopt({
    videoId: source.id,
    shotId: door.id,
    versionId: gridVersion.id,
    expectedRevision: revision(source),
  });
  // 第一个镜头：关键帧已采用；第二个镜头：只有关键帧，没有采用图片。
  const beats = board(source).shots[0].shots;
  let state = keyframes.addKeyframe({
    videoId: source.id,
    shotId: door.id,
    beatId: beats[0].id,
    expectedRevision: revision(source),
  });
  const keyframeAssetId = state.shots[0].shots[0].keyframe!.assetId;
  const keyframeVersion = await imageVersion(keyframeAssetId);
  keyframes.adoptKeyframe({
    videoId: source.id,
    shotId: door.id,
    beatId: beats[0].id,
    versionId: keyframeVersion.id,
    expectedRevision: revision(source),
  });
  keyframes.addKeyframe({
    videoId: source.id,
    shotId: door.id,
    beatId: beats[1].id,
    expectedRevision: revision(source),
  });

  state = storyboard.copyShot({
    videoId: source.id,
    shotId: door.id,
    targetVideoId: target.id,
    position: 0,
  }).storyboard;
  const copy = state.shots[0];

  // 宫格：新的 frame 素材属于目标视频，图片文件共用，不需要复核。
  const copiedGrid = db.require<Asset>('asset', copy.gridAssetId!);
  expect(copiedGrid).toMatchObject({ videoId: target.id, type: 'frame' });
  expect(copy.gridAssetId).not.toBe(grid.id);
  const copiedGridVersion = db.require<AssetVersion>('asset_version', copy.adoptedVersionId!);
  expect(copiedGridVersion.assetId).toBe(copiedGrid.id);
  expect(copiedGridVersion.fileId).toBe(gridVersion.fileId);
  expect(copy.imageNeedsReview).toBe(false);

  // 已采用的关键帧同样复制，不需要复核；没采用的只带一个空的关键帧素材。
  const [first, second] = copy.shots;
  expect(first.keyframe!.assetId).not.toBe(keyframeAssetId);
  expect(db.require<Asset>('asset', first.keyframe!.assetId).videoId).toBe(target.id);
  expect(db.require<AssetVersion>('asset_version', first.keyframe!.adoptedVersionId!).fileId).toBe(
    keyframeVersion.fileId,
  );
  expect(first.keyframe!.needsReview).toBe(false);
  expect(second.keyframe?.adoptedVersionId).toBeUndefined();
  expect(db.require<Asset>('asset', second.keyframe!.assetId).videoId).toBe(target.id);

  // 来源分镜段仍指向自己的素材。
  const sourceShot = board(source).shots[0];
  expect(sourceShot.gridAssetId).toBe(grid.id);
  expect(sourceShot.shots[0].keyframe!.assetId).toBe(keyframeAssetId);
});

test('an image that already needed review in the source still needs review after copying', async () => {
  const [door] = planBoard(source, ['Door']);
  const grid = storyboard.imageAsset({
    videoId: source.id,
    shotId: door.id,
    expectedRevision: revision(source),
  });
  const version = await imageVersion(grid.id);
  storyboard.adopt({
    videoId: source.id,
    shotId: door.id,
    versionId: version.id,
    expectedRevision: revision(source),
  });
  saveShot(source, door.id, { description: '改过的简述' });
  expect(board(source).shots[0].imageNeedsReview).toBe(true);

  const { storyboard: state } = storyboard.copyShot({
    videoId: source.id,
    shotId: door.id,
    targetVideoId: target.id,
    position: 0,
  });
  expect(state.shots[0].imageNeedsReview).toBe(true);
});

test('copying within the same video adds a copy right after the original', async () => {
  const lily = await adoptedAsset('Lily', source.id);
  const [door] = planBoard(source, ['Door', 'Exit']);
  saveShot(source, door.id, { referenceVersionIds: [lily.id] });

  const { storyboard: state } = storyboard.copyShot({
    videoId: source.id,
    shotId: door.id,
    targetVideoId: source.id,
    position: 1,
  });
  expect(state.shots.map((shot) => shot.title)).toEqual(['Door', 'Door（副本）', 'Exit']);
  expect(state.shots[1].referenceVersionIds).toEqual([lily.id]);
});

test('rejects other projects, invalid positions and videos without storyboards', () => {
  const [door] = planBoard(source, ['Door']);
  const otherProject = projects.create({ name: 'Other' });
  const outside = projects.createVideo({ projectId: otherProject.id, title: 'Elsewhere' });
  expect(() =>
    storyboard.copyShot({
      videoId: source.id,
      shotId: door.id,
      targetVideoId: outside.id,
      position: 0,
    }),
  ).toThrow(expect.objectContaining({ code: 'PROJECT_MISMATCH' }));
  expect(() =>
    storyboard.copyShot({
      videoId: source.id,
      shotId: door.id,
      targetVideoId: target.id,
      position: 5,
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_POSITION' }));
  const continuous = projects.createVideo({
    projectId,
    title: 'Continuous',
    productionMode: 'continuous',
  });
  expect(() =>
    storyboard.copyShot({
      videoId: source.id,
      shotId: door.id,
      targetVideoId: continuous.id,
      position: 0,
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_PRODUCTION_MODE' }));
});

test('lists storyboard videos of the project with their shots as copy targets', () => {
  planBoard(source, ['Door']);
  planBoard(target, ['Start', 'End']);
  projects.createVideo({ projectId, title: 'Continuous', productionMode: 'continuous' });
  const targets = storyboard.copyTargets({ videoId: source.id });
  expect(targets.map((item) => [item.title, item.shots.map((shot) => shot.title)])).toEqual([
    ['EP01', ['Door']],
    ['EP02', ['Start', 'End']],
  ]);
});
