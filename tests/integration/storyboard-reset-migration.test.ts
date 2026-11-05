import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { resetStoryboardData } from '../../src/storage/reset-storyboard';
import { DatabaseSync } from 'node:sqlite';

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-reset-storyboard-'));
  db = openDatabase(join(root, 'db.sqlite'));
  db.put('project', 'p', { name: 'P' });
  db.put(
    'video',
    'board-video',
    {
      projectId: 'p',
      title: '分镜',
      stageStates: {
        script: 'confirmed',
        assets: 'confirmed',
        storyboard: 'confirmed',
        plan: 'confirmed',
      },
    },
    0,
    'p',
  );
  db.put(
    'video',
    'continuous-video',
    { projectId: 'p', title: '持续', productionMode: 'continuous', stageStates: {} },
    0,
    'p',
  );
  db.put(
    'stage',
    'script-stage',
    { videoId: 'board-video', stage: 'script', content: {} },
    0,
    'board-video',
  );
  db.put(
    'stage',
    'board-stage',
    { videoId: 'board-video', stage: 'storyboard', content: [{ title: '旧' }] },
    0,
    'board-video',
  );
  db.put('board_shot', 'shot-1', { videoId: 'board-video', active: true }, 0, 'board-video');
  db.put(
    'board_migration',
    'board-migration:board-video',
    { videoId: 'board-video' },
    0,
    'board-video',
  );
  db.put('shot', 'production:shot-1', { videoId: 'board-video' }, 0, 'board-video');
  db.put('segment', 'segment-1', { videoId: 'board-video', active: true }, 0, 'board-video');
  db.put('job', 'job-1', { videoId: 'board-video', segmentId: 'segment-1' }, 0, 'segment-1');
  db.put('image_job_receipt', 'receipt-1', { path: 'x' }, 0, 'job-1');
  db.put('result', 'result-1', { jobId: 'job-1', segmentId: 'segment-1' }, 0, 'job-1');
  db.put('edit', 'edit-1', { videoId: 'board-video', clips: [] }, 0, 'board-video');
  db.put('seam', 'seam-1', { videoId: 'board-video' }, 0, 'board-video');
  db.put(
    'asset',
    'frame-asset',
    { projectId: 'p', videoId: 'board-video', type: 'frame', name: '截取' },
    0,
    'p',
  );
  db.put('job', 'asset-job', { projectId: 'p', assetId: 'frame-asset' }, 0, 'frame-asset');
  db.put(
    'segment',
    'continuous-segment',
    { videoId: 'continuous-video', active: true },
    0,
    'continuous-video',
  );
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('wipes storyboard-mode boards, segments and their jobs', () => {
  resetStoryboardData(db);
  for (const [kind, id] of [
    ['board_shot', 'shot-1'],
    ['board_migration', 'board-migration:board-video'],
    ['shot', 'production:shot-1'],
    ['segment', 'segment-1'],
    ['job', 'job-1'],
    ['image_job_receipt', 'receipt-1'],
    ['result', 'result-1'],
    ['edit', 'edit-1'],
    ['seam', 'seam-1'],
  ])
    expect(db.get(kind, id)).toBeUndefined();
  const video = db.require<{ stageStates: Record<string, string> }>('video', 'board-video');
  expect(video.stageStates).toEqual({ script: 'confirmed', assets: 'confirmed' });
});

test('removes storyboard stage revisions so nothing is re-imported', () => {
  resetStoryboardData(db);
  expect(db.get('stage', 'board-stage')).toBeUndefined();
});

test('keeps scripts, assets and continuous-mode segments', () => {
  resetStoryboardData(db);
  expect(db.get('stage', 'script-stage')).toBeDefined();
  expect(db.get('asset', 'frame-asset')).toBeDefined();
  expect(db.get('job', 'asset-job')).toBeDefined();
  expect(db.get('segment', 'continuous-segment')).toBeDefined();
});

test('opening an older database runs the reset once', () => {
  db.close();
  // 模拟升级前的数据库：去掉迁移记录 3。
  const raw = new DatabaseSync(join(root, 'db.sqlite'));
  raw.exec('DELETE FROM migrations WHERE version=3');
  raw.close();
  db = openDatabase(join(root, 'db.sqlite'));
  expect(db.get('board_shot', 'shot-1')).toBeUndefined();
  expect(db.get('segment', 'continuous-segment')).toBeDefined();
  db.put('board_shot', 'shot-2', { videoId: 'board-video', active: true }, 0, 'board-video');
  db.close();
  db = openDatabase(join(root, 'db.sqlite'));
  expect(db.get('board_shot', 'shot-2')).toBeDefined();
});
