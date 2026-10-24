import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { MediaStore } from '../../src/storage/media-store';
import { MediaService } from '../../src/features/media/service';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('existing video results get cached thumbnails and missing cached files are regenerated', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-thumb-')),
    db = openDatabase(join(root, 'db.sqlite')),
    store = new MediaStore(db, root),
    service = new MediaService(db, store);
  try {
    const clip = join(root, 'clip.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=320x180:r=24',
      '-t',
      '0.3',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    const file = await store.register(clip);
    const [a, b] = await Promise.all([
      service.thumbnail({ fileId: file.id }),
      service.thumbnail({ fileId: file.id }),
    ]);
    expect(a.fileId).toBe(b.fileId);
    expect(db.require<any>('file', a.fileId).mime).toBe('image/jpeg');
    expect((await probeMedia(store.resolve(a.fileId))).width).toBeLessThanOrEqual(320);
    expect((await service.thumbnail({ fileId: file.id })).fileId).toBe(a.fileId);
    unlinkSync(store.resolve(a.fileId));
    expect((await service.thumbnail({ fileId: file.id })).fileId).not.toBe(a.fileId);
    await expect(service.thumbnail({ fileId: 'missing' })).rejects.toThrow();
    expect((await service.thumbnail({ fileId: file.id })).fileId).toBeTruthy();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
