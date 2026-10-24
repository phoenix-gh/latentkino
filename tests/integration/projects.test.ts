import { beforeEach, afterEach, test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
let root: string, db: StudioDb, service: ProjectService;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-projects-'));
  db = openDatabase(join(root, 'db.sqlite'));
  service = new ProjectService(db);
});
afterEach(() => {
  db?.close();
  rmSync(root, { recursive: true, force: true });
});
test('two videos share a project but preserve independent editable content after reopening', () => {
  const p = service.create({ name: '森林奇遇' });
  const a = service.createVideo({ projectId: p.id, title: '发光的门' });
  const b = service.createVideo({ projectId: p.id, title: '月光湖畔' });
  service.saveVideo({ ...a, brief: '小女孩找到一扇门' });
  expect(service.workspace(b.id).video.brief).toBe('');
  expect(service.workspace(a.id).segments).toHaveLength(1);
  expect(service.listVideos(p.id)).toHaveLength(2);
  db.close();
  db = openDatabase(join(root, 'db.sqlite'));
  service = new ProjectService(db);
  expect(service.workspace(a.id).video.brief).toBe('小女孩找到一扇门');
});
test('ratio is editable per video until project lock and segment cannot override it', () => {
  let p = service.create({ name: '项目' });
  let v = service.createVideo({ projectId: p.id, title: '视频' });
  v = service.saveVideo({
    ...v,
    spec: { ...v.spec, aspectRatio: '9:16', width: 1080, height: 1920 },
  });
  expect(v.spec.aspectRatio).toBe('9:16');
  p = service.save({ ...p, ratioLocked: true });
  const locked = service.workspace(v.id).video;
  expect(() =>
    service.saveVideo({
      ...locked,
      spec: { ...locked.spec, aspectRatio: '1:1', width: 1080, height: 1080 },
    }),
  ).toThrow(expect.objectContaining({ code: 'RATIO_LOCKED' }));
});
test('stale writes cannot silently overwrite the current video', () => {
  const p = service.create({ name: '项目' }),
    v = service.createVideo({ projectId: p.id, title: '视频' });
  service.saveVideo({ ...v, title: '新标题' });
  expect(() => service.saveVideo({ ...v, title: '旧窗口' })).toThrow(
    expect.objectContaining({ code: 'REVISION_CONFLICT' }),
  );
});
