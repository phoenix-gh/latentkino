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

test('record projections return only selected scalar fields and reject unsafe field definitions', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-studio-projection-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  try {
    db.put('job', 'job-1', {
      status: 'running',
      snapshot: { workflow: { name: '图片工作流', template: { private: 'large request' } } },
      progress: 0.5,
      stopped: false,
    });
    db.put('project', 'project-1', { name: '不会混入任务' });

    expect(
      db.listProjection('job', {
        id: 'id',
        workflowName: 'snapshot.workflow.name',
        progress: 'progress',
        stopped: 'stopped',
        missing: 'snapshot.imageApi.model',
      }),
    ).toEqual([
      { id: 'job-1', workflowName: '图片工作流', progress: 0.5, stopped: 0, missing: null },
    ]);
    expect(() => db.listProjection('job', {})).toThrow();
    expect(() => db.listProjection('job', { 'id; DROP TABLE records': 'id' })).toThrow();
    expect(() => db.listProjection('job', { id: "id') FROM records --" })).toThrow();
    expect(() => db.listProjection('job', { id: 'snapshot.*' })).toThrow();
    expect(db.require<{ status: string }>('job', 'job-1').status).toBe('running');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
