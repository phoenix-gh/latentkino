import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AuthoringService } from '../../src/features/authoring/service';
test('missing video workflow is rejected before a plan requests an LLM', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-preflight-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' });
    db.put('video', v.id, { ...v, stageStates: { assets: 'confirmed' } }, v.revision);
    const author = new AuthoringService(db, ps, {} as any, {} as any);
    await expect(author.generate({ videoId: v.id, stage: 'plan' })).rejects.toThrow(
      expect.objectContaining({ code: 'WORKFLOW_NOT_CONFIGURED' }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('confirmation gates downstream creation and edits invalidate only the affected video', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-authoring-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'A', brief: '一个女孩' }),
      b = ps.createVideo({ projectId: p.id, title: 'B' });
    const author = new AuthoringService(db, ps, {} as any, {} as any);
    expect(() => author.confirm({ videoId: v.id, stage: 'script' })).toThrow(
      expect.objectContaining({ code: 'PREVIOUS_STAGE_UNCONFIRMED' }),
    );
    author.confirm({ videoId: v.id, stage: 'brief' });
    const r = author.save({ videoId: v.id, stage: 'script', content: '女孩打开门。' });
    expect(r.status).toBe('pending_confirmation');
    author.confirm({ videoId: v.id, stage: 'script' });
    author.save({
      videoId: v.id,
      stage: 'storyboard',
      content: [{ title: '开门', description: '女孩开门', seconds: 8 }],
    });
    author.confirm({ videoId: v.id, stage: 'storyboard' });
    author.save({ videoId: v.id, stage: 'script', content: '女孩关上门。' });
    expect(ps.workspace(v.id).video.stageStates.storyboard).toBe('needs_update');
    expect(ps.workspace(b.id).video.stageStates.storyboard).toBeUndefined();
    const current = ps.workspace(v.id);
    db.put(
      'video',
      v.id,
      {
        ...current.video,
        stageStates: { plan: 'confirmed', review: 'confirmed', export: 'confirmed' },
      },
      current.video.revision,
    );
    ps.saveSegment({ ...current.segments[0], description: '更新镜头' });
    expect(ps.workspace(v.id).video.stageStates).toMatchObject({
      plan: 'needs_update',
      review: 'needs_update',
      export: 'needs_update',
    });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
