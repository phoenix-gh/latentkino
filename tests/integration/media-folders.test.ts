import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { MediaStore } from '../../src/storage/media-store';

const databases: ReturnType<typeof openDatabase>[] = [];
const temporaryRoots: string[] = [];
afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-media-folders-'));
  temporaryRoots.push(root);
  const db = openDatabase(join(root, 'studio.sqlite'));
  databases.push(db);
  db.put('project', 'project-a', { name: '同名/项目' });
  db.put('project', 'project-b', { name: '同名/项目' });
  db.put('video', 'video-a', { projectId: 'project-a', title: '第一集' });
  return { db, media: new MediaStore(db, root), root };
}
test('concurrent writes retain their explicit project and video ownership and stable folders', async () => {
  const { db, media } = fixture();
  const [video, shared] = await Promise.all([
    media.writeBuffer(Buffer.from('video'), '.png', { videoId: 'video-a' }),
    media.writeBuffer(Buffer.from('shared'), '.png', { projectId: 'project-b' }),
  ]);
  expect(video.relativePath).toMatch(/项目.*project-a.*视频.*video-a.*图片/);
  expect(shared.relativePath).toMatch(/项目.*project-b.*公共素材/);
  expect(readFileSync(media.resolve(video.id), 'utf8')).toBe('video');
  db.put('project', 'project-a', { name: '改名' });
  const next = await media.writeBuffer(Buffer.from('next'), '.png', { videoId: 'video-a' });
  expect(next.relativePath.split(/[\\/]/).slice(0, -1)).toEqual(
    video.relativePath.split(/[\\/]/).slice(0, -1),
  );
});

test('recovered jobs resolve ownership from the frozen snapshot instead of the active page', async () => {
  const { media } = fixture();
  const job = {
    id: 'job-a',
    snapshot: { tool: { kind: 'h3-board', input: { archiveId: 'production-a' } } },
  };
  const path = join(media.root, 'background.png');
  writeFileSync(path, 'background');
  const file = await media.register(path, undefined, media.owner(job));
  expect(file.relativePath).toMatch(/工具.*H3视频.*production-a/);
  expect(file.relativePath).not.toContain('project-b');
});
test('files without an owner go to the unsorted shared folder', async () => {
  const { media } = fixture();
  const file = await media.writeBuffer(Buffer.from('loose'), '.png');
  expect(file.relativePath).toMatch(/公共素材.*待归类/);
});
test('tool productions and independent tools are isolated', async () => {
  const { media } = fixture();
  const first = await media.writeBuffer(Buffer.from('one'), '.png', {
    tool: 'h3-video',
    productionId: 'one',
  });
  const second = await media.writeBuffer(Buffer.from('two'), '.png', {
    tool: 'h3-video',
    productionId: 'two',
  });
  const image = await media.writeBuffer(Buffer.from('image'), '.png', {
    tool: 'h3-image',
    productionId: 'one',
  });
  expect(first.relativePath).toMatch(/工具.*H3视频.*one/);
  expect(second.relativePath).toMatch(/工具.*H3视频.*two/);
  expect(image.relativePath).toMatch(/工具.*图片生成.*one/);
  expect(existsSync(media.resolve(first.id))).toBe(true);
});
