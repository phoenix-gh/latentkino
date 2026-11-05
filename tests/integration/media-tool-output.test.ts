import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeMedia, resolveToolPath, runMediaTool } from '../../src/features/media/process';

// 进程退出时 stdout 可能还没读完；并发探测时曾出现 JSON 被截断、报「无法读取媒体信息」。
test('并发探测媒体信息时 stdout 完整读取', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-probe-'));
  try {
    const clip = join(root, 'clip.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=green:s=160x90:r=24',
      '-t',
      '0.5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    const probes = Array.from({ length: 40 }, () => probeMedia(clip));
    const results = await Promise.allSettled(probes);
    const failures = results.filter((result) => result.status === 'rejected');
    expect(failures).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);
