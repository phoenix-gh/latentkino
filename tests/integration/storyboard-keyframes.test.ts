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
import type { Asset, Job, Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;
let projects: ProjectService;
let assets: AssetService;
let storyboard: StoryboardService;
let keyframes: KeyframeService;
let video: Video;
const llm = { generate: vi.fn() };
const jobs = { generateAsset: vi.fn() };
const frames = { extract: vi.fn() };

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

/** 一个两镜头的分镜段：0-2 秒和 2-5 秒。 */
function twoBeatShot(): BoardShot {
  db.put(
    'stage',
    randomUUID(),
    {
      videoId: video.id,
      stage: 'storyboard',
      content: [
        {
          title: 'Door',
          description: '女孩推门进林',
          seconds: 5,
          shots: [
            { start: 0, end: 2, text: '女孩站在门前' },
            { start: 2, end: 5, text: '女孩推开门' },
          ],
        },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  return board().shots[0];
}

const target = (shot: BoardShot, index: number) => ({
  videoId: video.id,
  shotId: shot.id,
  beatId: shot.shots[index].id,
  expectedRevision: revision(),
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-keyframes-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
  assets = new AssetService(db, join(root, 'media'));
  const project = projects.create({ name: 'Project' });
  video = projects.createVideo({ projectId: project.id, title: 'Video' });
  llm.generate.mockReset();
  jobs.generateAsset.mockReset();
  frames.extract.mockReset();
  jobs.generateAsset.mockImplementation((input) => {
    const asset = db.require<Asset>('asset', input.assetId);
    return db.put(
      'job',
      randomUUID(),
      {
        assetId: asset.id,
        videoId: input.videoId,
        projectId: asset.projectId,
        status: 'created',
        snapshot: { references: input.references, parameters: input.parameters },
        resultIds: [],
      },
      0,
      asset.id,
    ).data as unknown as Job;
  });
  storyboard = new StoryboardService(
    db,
    projects,
    assets,
    { resolveModel: () => ({ provider: {}, model: {} }) } as any,
    llm as any,
    jobs,
  );
  keyframes = new KeyframeService(db, storyboard, assets, frames);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('adds a keyframe asset to the chosen beat', () => {
  const shot = twoBeatShot();
  const state = keyframes.addKeyframe(target(shot, 1));
  const beat = state.shots[0].shots[1];
  expect(beat.keyframe).toMatchObject({ prompt: { zh: '', en: '' }, isFirstFrame: false });
  expect(db.require<Asset>('asset', beat.keyframe!.assetId)).toMatchObject({
    type: 'frame',
    videoId: video.id,
    name: 'Door · Shot 2',
  });
  expect(state.shots[0].shots[0].keyframe).toBeUndefined();
  const removed = keyframes.removeKeyframe(target(state.shots[0], 1));
  expect(removed.shots[0].shots[1].keyframe).toBeUndefined();
  expect(db.get('asset', beat.keyframe!.assetId)).toBeDefined();
});

test('only the first beat can be the first frame', () => {
  const shot = twoBeatShot();
  keyframes.addKeyframe(target(shot, 0));
  keyframes.addKeyframe(target(board().shots[0], 1));
  expect(() => keyframes.setFirstFrame({ ...target(board().shots[0], 1), enabled: true })).toThrow(
    expect.objectContaining({ code: 'FIRST_FRAME_ONLY' }),
  );
  const state = keyframes.setFirstFrame({ ...target(board().shots[0], 0), enabled: true });
  expect(state.shots[0].shots[0].keyframe?.isFirstFrame).toBe(true);
});

test('adopts a keyframe picked from an existing asset', async () => {
  const shot = twoBeatShot();
  const captured = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'frame',
    name: '上一段 · 4.80 秒',
    description: '',
  });
  const capturedVersion = await imageVersion(captured.id);
  const state = await keyframes.pickKeyframeVersion({
    ...target(shot, 0),
    versionId: capturedVersion.id,
  });
  const keyframe = state.shots[0].shots[0].keyframe!;
  const adopted = db.require<{ assetId: string }>('asset_version', keyframe.adoptedVersionId!);
  expect(adopted.assetId).toBe(keyframe.assetId);
  expect(keyframe.adoptedVersionId).not.toBe(capturedVersion.id);
  expect(keyframe.needsReview).toBe(false);
});

test('captures a video frame as the keyframe', async () => {
  const shot = twoBeatShot();
  const captured = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'frame',
    name: '截取',
    description: '',
  });
  const capturedVersion = await imageVersion(captured.id);
  frames.extract.mockResolvedValue({ version: capturedVersion });
  const state = await keyframes.captureKeyframe({ ...target(shot, 1), resultId: 'r1', index: 7 });
  expect(frames.extract).toHaveBeenCalledWith({ videoId: video.id, resultId: 'r1', index: 7 });
  expect(state.shots[0].shots[1].keyframe?.adoptedVersionId).toBeTruthy();
});

test('rejects a generated version whose beat changed', async () => {
  const shot = twoBeatShot();
  keyframes.addKeyframe(target(shot, 1));
  const current = board().shots[0];
  storyboard.save({
    videoId: video.id,
    expectedRevision: revision(),
    shots: [
      {
        ...current,
        shots: current.shots.map((beat, index) =>
          index === 1
            ? { ...beat, keyframe: { ...beat.keyframe!, prompt: { zh: '门', en: 'door' } } }
            : beat,
        ),
      },
    ],
  });
  const job = keyframes.generateKeyframeImage(target(board().shots[0], 1));
  expect(job.snapshot.parameters).toMatchObject({ beatId: current.shots[1].id });
  db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
  const assetId = board().shots[0].shots[1].keyframe!.assetId;
  const generated = await imageVersion(assetId);
  db.put('asset_version', generated.id, { ...generated, sourceJobId: job.id }, generated.revision);
  const edited = board().shots[0];
  storyboard.save({
    videoId: video.id,
    expectedRevision: revision(),
    shots: [
      {
        ...edited,
        shots: edited.shots.map((beat, index) => (index === 1 ? { ...beat, text: '改了' } : beat)),
      },
    ],
  });
  await expect(
    Promise.resolve().then(() =>
      keyframes.adoptKeyframe({ ...target(board().shots[0], 1), versionId: generated.id }),
    ),
  ).rejects.toMatchObject({ code: 'STALE_IMAGE_SOURCE' });
});

test('generateKeyframeImage requires a prompt', () => {
  const shot = twoBeatShot();
  keyframes.addKeyframe(target(shot, 0));
  expect(() => keyframes.generateKeyframeImage(target(board().shots[0], 0))).toThrow(
    expect.objectContaining({ code: 'EMPTY_PROMPT' }),
  );
});

test('clearKeyframeAdoption keeps the keyframe and its versions', async () => {
  const shot = twoBeatShot();
  const captured = assets.create({
    projectId: video.projectId,
    videoId: video.id,
    type: 'frame',
    name: '截取',
    description: '',
  });
  const capturedVersion = await imageVersion(captured.id);
  await keyframes.pickKeyframeVersion({ ...target(shot, 0), versionId: capturedVersion.id });
  const state = keyframes.clearKeyframeAdoption(target(board().shots[0], 0));
  const keyframe = state.shots[0].shots[0].keyframe!;
  expect(keyframe.adoptedVersionId).toBeUndefined();
  expect(db.list('asset_version', keyframe.assetId)).toHaveLength(1);
});
