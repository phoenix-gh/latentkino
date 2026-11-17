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
import {
  KEYFRAME_START_RULE,
  KEYFRAME_END_RULE,
} from '../../src/features/prompts/operations/output-contracts';
import { LAST_FRAME_ID, type BoardShot } from '../../src/features/storyboard/types';
import type { Asset, Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;
let projects: ProjectService;
let assets: AssetService;
let storyboard: StoryboardService;
let keyframes: KeyframeService;
let video: Video;

const revision = () => db.require<Video>('video', video.id).revision;
const board = () => storyboard.get({ videoId: video.id });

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

function newService(target: Video) {
  return new StoryboardService(
    db,
    projects,
    assets,
    { resolveModel: () => ({ provider: {}, model: {} }) } as never,
    { generate: vi.fn() } as never,
    { generateAsset: vi.fn() } as never,
  );
}

/** 单镜头分镜段，0–5 秒。 */
function singleBeatShot(target: Video): BoardShot {
  const shot = {
    id: randomUUID(),
    videoId: target.id,
    order: 0,
    title: '奔跑',
    description: '刺猬在雨夜奔跑',
    shots: [{ id: 'b1', start: 0, end: 5, text: '刺猬沿木栈道奔跑' }],
    transition: '',
    ambience: '',
    seconds: 5,
    referenceVersionIds: [],
    active: true,
  } as unknown as BoardShot;
  storyboard.save({
    videoId: target.id,
    shots: [shot],
    expectedRevision: db.require<Video>('video', target.id).revision,
  });
  return board().shots[0];
}

function frameAsset(name: string) {
  return assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'frame',
    name,
    description: '',
  });
}

/** 给镜头挂首帧、给分镜段挂尾帧，返回两个采用的版本 id。 */
async function firstAndLast(shot: BoardShot) {
  const first = await imageVersion(frameAsset('首帧来源').id);
  const last = await imageVersion(frameAsset('尾帧来源').id);
  await keyframes.pickKeyframeVersion({
    videoId: video.id,
    shotId: shot.id,
    beatId: 'b1',
    versionId: first.id,
    expectedRevision: revision(),
  });
  keyframes.setFirstFrame({
    videoId: video.id,
    shotId: shot.id,
    beatId: 'b1',
    enabled: true,
    expectedRevision: revision(),
  });
  const state = await keyframes.pickKeyframeVersion({
    videoId: video.id,
    shotId: shot.id,
    beatId: LAST_FRAME_ID,
    versionId: last.id,
    expectedRevision: revision(),
  });
  return state.shots[0];
}

function saveMode(shot: BoardShot, generationMode: BoardShot['generationMode']) {
  return storyboard.save({
    videoId: video.id,
    shots: [{ ...shot, generationMode }],
    expectedRevision: revision(),
  }).shots[0];
}

function segmentOf(shotId: string) {
  return projects
    .workspace(video.id)
    .segments.find((segment) => segment.active && segment.planSource?.boardShotId === shotId)!;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-last-frame-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
  assets = new AssetService(db, join(root, 'media'));
  const project = projects.create({ name: 'Free', productionMode: 'free' });
  video = projects.createVideo({ projectId: project.id, title: 'Video' });
  storyboard = newService(video);
  keyframes = new KeyframeService(db, storyboard, assets, { extract: vi.fn() });
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('单镜头同时挂首帧和尾帧，首尾帧方式按首帧在前、尾帧在后提交', async () => {
  const shot = await firstAndLast(singleBeatShot(video));
  const firstId = shot.shots[0].keyframe!.adoptedVersionId!;
  const lastId = shot.lastFrame!.adoptedVersionId!;
  expect(db.require<Asset>('asset', shot.lastFrame!.assetId).name).toBe('奔跑 · 尾帧');
  saveMode(shot, 'FL2VA');
  const segment = segmentOf(shot.id);
  expect(segment.generationMode).toBe('FL2VA');
  expect(segment.references.map((ref) => [ref.assetVersionId, ref.role])).toEqual([
    [firstId, 'first_frame'],
    [lastId, 'last_frame'],
  ]);
});

test('尾帧不能设为首帧', () => {
  const shot = singleBeatShot(video);
  keyframes.addKeyframe({
    videoId: video.id,
    shotId: shot.id,
    beatId: LAST_FRAME_ID,
    expectedRevision: revision(),
  });
  expect(() =>
    keyframes.setFirstFrame({
      videoId: video.id,
      shotId: shot.id,
      beatId: LAST_FRAME_ID,
      enabled: true,
      expectedRevision: revision(),
    }),
  ).toThrow(expect.objectContaining({ code: 'FIRST_FRAME_ONLY' }));
});

test('故事创作视频不能保存首尾帧方式', () => {
  const project = projects.create({ name: 'Story' });
  video = projects.createVideo({ projectId: project.id, title: 'Story' });
  const shot = singleBeatShot(video);
  expect(() => saveMode(shot, 'FL2VA')).toThrow(expect.objectContaining({ code: 'INVALID_MODE' }));
});

test('改最后一个镜头的文字后尾帧需要复核', async () => {
  const shot = await firstAndLast(singleBeatShot(video));
  expect(shot.lastFrame!.needsReview).toBe(false);
  const changed = storyboard.save({
    videoId: video.id,
    shots: [{ ...shot, shots: [{ ...shot.shots[0], text: '刺猬停下回头' }] }],
    expectedRevision: revision(),
  }).shots[0];
  expect(changed.lastFrame!.needsReview).toBe(true);
});

test('切回参考生视频时尾帧保留但不提交', async () => {
  const shot = saveMode(await firstAndLast(singleBeatShot(video)), 'FL2VA');
  const switched = saveMode(shot, 'Reference');
  expect(switched.lastFrame?.adoptedVersionId).toBeDefined();
  expect(segmentOf(shot.id).references.some((ref) => ref.role === 'last_frame')).toBe(false);
});

test('保存不能改尾帧的采用版本', async () => {
  const shot = await firstAndLast(singleBeatShot(video));
  expect(() =>
    storyboard.save({
      videoId: video.id,
      shots: [{ ...shot, lastFrame: { ...shot.lastFrame!, adoptedVersionId: 'other' } }],
      expectedRevision: revision(),
    }),
  ).toThrow(expect.objectContaining({ code: 'IMAGE_OPERATION_REQUIRED' }));
});

test('保存分镜段时尾帧提示词草稿会保存下来', () => {
  const shot = singleBeatShot(video);
  const added = keyframes.addKeyframe({
    videoId: video.id,
    shotId: shot.id,
    beatId: LAST_FRAME_ID,
    expectedRevision: revision(),
  }).shots[0];
  const saved = storyboard.save({
    videoId: video.id,
    shots: [{ ...added, lastFrame: { ...added.lastFrame!, prompt: { zh: '刺猬回头', en: '' } } }],
    expectedRevision: revision(),
  }).shots[0];
  expect(saved.lastFrame?.prompt.zh).toBe('刺猬回头');
});

test('首尾帧的提示词上下文分别标明动作开始前与结束后的画面', () => {
  const shot = singleBeatShot(video);
  keyframes.addKeyframe({
    videoId: video.id,
    shotId: shot.id,
    beatId: 'b1',
    expectedRevision: revision(),
  });
  keyframes.addKeyframe({
    videoId: video.id,
    shotId: shot.id,
    beatId: LAST_FRAME_ID,
    expectedRevision: revision(),
  });
  const end = JSON.parse(
    keyframes.promptContext({ videoId: video.id, shotId: shot.id, beatId: LAST_FRAME_ID }).values
      .context_json as string,
  );
  const start = JSON.parse(
    keyframes.promptContext({ videoId: video.id, shotId: shot.id, beatId: 'b1' }).values
      .context_json as string,
  );
  expect(end.shot.frame).toBe('end');
  expect(end.shot.frameNote).toBe(KEYFRAME_END_RULE);
  expect(start.shot.frame).toBe('start');
  expect(start.shot.frameNote).toBe(KEYFRAME_START_RULE);
});
