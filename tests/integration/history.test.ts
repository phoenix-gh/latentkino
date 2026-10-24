import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { HistoryService } from '../../src/features/history/service';
test('adoption ignores historical dimensions while preserving editing, video specifications and ownership', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-history-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'A' }),
      other = ps.createVideo({ projectId: p.id, title: 'B' }),
      s = ps.workspace(v.id).segments[0];
    const snapshot = {
      videoSpec: { ...v.spec, aspectRatio: '9:16', width: 90, height: 160 },
      description: '历史描述',
      prompts: { zh: '旧中文', en: 'old English', submitLanguage: 'en', syncState: 'synced' },
      references: [],
      plannedSeconds: 8,
    };
    db.put('job', 'job', { snapshot, videoId: v.id, segmentId: s.id, status: 'succeeded' });
    const r = db.put('result', 'result', {
      videoId: v.id,
      segmentId: s.id,
      projectId: p.id,
      jobId: 'job',
      fileId: 'file',
    }).data;
    const history = new HistoryService(db, ps);
    history.adopt({ videoId: v.id, segmentId: s.id, resultId: r.id });
    expect(ps.workspace(v.id).segments[0].description).toBe('');
    history.restore({ videoId: v.id, resultId: r.id });
    expect(ps.workspace(v.id).segments[0].description).toBe('历史描述');
    expect(ps.workspace(v.id).video.spec.aspectRatio).toBe('16:9');
    expect(() =>
      history.adopt({
        videoId: other.id,
        segmentId: ps.workspace(other.id).segments[0].id,
        resultId: r.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'VIDEO_MISMATCH' }));
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
