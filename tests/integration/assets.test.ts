import { test, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
test('asset revisions stay pinned across videos and foreign-project references are rejected', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-assets-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      as = new AssetService(db, join(root, '媒体'));
    const p = ps.create({ name: '项目 A' }),
      q = ps.create({ name: '项目 B' }),
      a = ps.createVideo({ projectId: p.id, title: 'A' }),
      b = ps.createVideo({ projectId: p.id, title: 'B' }),
      c = ps.createVideo({ projectId: q.id, title: 'C' });
    const asset = as.create({ projectId: p.id, type: 'character', name: '小夏', description: '' });
    const source = join(root, '角色 小夏.png');
    writeFileSync(
      source,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const v1 = await as.addVersion(asset.id, source);
    for (const video of [a, b]) {
      const seg = ps.workspace(video.id).segments[0];
      ps.saveSegment({
        ...seg,
        references: [{ assetVersionId: v1.id, role: 'character', slot: 0 }],
      });
    }
    await as.addVersion(asset.id, source);
    expect(ps.workspace(a.id).segments[0].references[0].assetVersionId).toBe(v1.id);
    expect(ps.workspace(b.id).segments[0].references[0].assetVersionId).toBe(v1.id);
    const seg = ps.workspace(c.id).segments[0];
    expect(() =>
      ps.saveSegment({
        ...seg,
        references: [{ assetVersionId: v1.id, role: 'character', slot: 0 }],
      }),
    ).toThrow(expect.objectContaining({ code: 'PROJECT_MISMATCH' }));
    expect(() => as.media.resolve('../outside')).toThrow();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
