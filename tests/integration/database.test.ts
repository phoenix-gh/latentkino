import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';

test('metadata survives reopening and stale revisions cannot overwrite saved edits', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-studio-'));
  let db: ReturnType<typeof openDatabase> | undefined;
  try {
    db = openDatabase(join(root, 'studio.sqlite'));
    const saved = db.put('project', 'p1', { name: '森林奇遇' });
    db.close();
    db = openDatabase(join(root, 'studio.sqlite'));
    expect(db.get<{ name: string }>('project', 'p1')?.data.name).toBe('森林奇遇');
    db.put('project', 'p1', { name: '更新名称' }, saved.revision);
    expect(() => db!.put('project', 'p1', { name: '过期修改' }, saved.revision)).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    expect(db.get<{ name: string }>('project', 'p1')?.data.name).toBe('更新名称');
    db.close();
  } finally {
    if (db)
      try {
        db.close();
      } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});
