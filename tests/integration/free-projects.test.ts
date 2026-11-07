import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { getProductionFlow } from '../../src/shared/production-flows';
import { AssetService } from '../../src/features/assets/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import type { Video } from '../../src/shared/domain';

let root: string;
let db: StudioDb;
let projects: ProjectService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-free-project-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

test('自由创作项目新建的视频是 free，进入视频创作', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  const video = projects.createVideo({ projectId: project.id, title: 'A' });
  expect(video.productionMode).toBe('free');
  expect(getProductionFlow(video).stages).toEqual(['assets', 'storyboard', 'export']);
});

test('旧项目没有制作方式时新建故事创作视频', () => {
  const project = projects.create({ name: 'Old' });
  expect(project.productionMode).toBeUndefined();
  expect(projects.createVideo({ projectId: project.id, title: 'A' }).productionMode).toBe(
    'storyboard',
  );
});

test('项目里还没有视频时可以修改制作方式，新建的视频用新方式', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  const saved = projects.save({ ...project, productionMode: 'storyboard' });
  expect(saved.productionMode).toBe('storyboard');
  expect(projects.createVideo({ projectId: project.id, title: 'A' }).productionMode).toBe(
    'storyboard',
  );
});

test('项目里已有视频时不能修改制作方式，其他设置照常保存', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  projects.createVideo({ projectId: project.id, title: 'A' });
  const current = db.require<typeof project>('project', project.id);
  expect(() => projects.save({ ...current, productionMode: 'storyboard' })).toThrow(
    '项目里已有视频，不能修改制作方式。',
  );
  const renamed = projects.save({ ...current, name: '改名' });
  expect(renamed).toMatchObject({ name: '改名', productionMode: 'free' });
});

test('删除项目里全部视频后又可以修改制作方式', async () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  const video = projects.createVideo({ projectId: project.id, title: 'A' });
  await projects.removeVideo({ videoId: video.id, expectedRevision: video.revision });
  const current = db.require<typeof project>('project', project.id);
  expect(projects.save({ ...current, productionMode: 'storyboard' }).productionMode).toBe(
    'storyboard',
  );
});

test('修改制作方式也只能是自由创作或故事创作', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  expect(() =>
    projects.save({ ...project, productionMode: 'continuous' as unknown as 'free' }),
  ).toThrow();
});

test('项目制作方式只能是自由创作或故事创作', () => {
  expect(() =>
    projects.create({ name: 'C', productionMode: 'continuous' as unknown as 'free' }),
  ).toThrow();
});

test('显式指定制作方式仍可创建（旧流程测试夹具使用）', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  const video = projects.createVideo({
    projectId: project.id,
    title: 'C',
    productionMode: 'continuous',
  });
  expect(video.productionMode).toBe('continuous');
});

test('自由创作没有脚本时，分镜段提示词上下文的创意为空', () => {
  const project = projects.create({ name: 'F', productionMode: 'free' });
  const video = projects.createVideo({ projectId: project.id, title: 'A' });
  const storyboard = new StoryboardService(
    db,
    projects,
    new AssetService(db, join(root, 'media')),
    { resolveModel: () => ({ provider: {}, model: {} }) } as never,
    { generate: vi.fn() } as never,
    { generateAsset: vi.fn() } as never,
  );
  const shot = {
    id: randomUUID(),
    videoId: video.id,
    order: 0,
    title: '一段',
    description: '刺猬在雨夜奔跑',
    shots: [{ id: 'b1', start: 0, end: 5, text: '刺猬奔跑' }],
    transition: '',
    ambience: '',
    seconds: 5,
    referenceVersionIds: [],
    active: true,
  };
  storyboard.save({
    videoId: video.id,
    shots: [shot as never],
    expectedRevision: db.require<Video>('video', video.id).revision,
  });
  const { values } = storyboard.promptContext({ videoId: video.id, shotId: shot.id });
  expect(values.brief).toBe('');
  expect(values.shot_description).toContain('刺猬');
});
