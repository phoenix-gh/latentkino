import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runMediaTool, probeMedia, resolveToolPath } from '../../src/features/media/process';
test('real video metadata is read for a unicode path without invoking a shell', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-media-'));
  try {
    const path = join(root, '森林 预览.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=320x180:r=24',
      '-t',
      '0.5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path,
    ]);
    const info = await probeMedia(path);
    expect(info.width).toBe(320);
    expect(info.height).toBe(180);
    expect(info.durationSeconds).toBeGreaterThan(0.4);
    expect(info.hasAudio).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
