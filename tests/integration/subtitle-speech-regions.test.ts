import { expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { detectSpeechRegions } from '../../src/features/editing/subtitle-transcriber';

test('较响的片头片尾音调不算讲话，轻声台词仍能定位，时间相对裁剪入点', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-subtitle-vad-'));
  try {
    const path = join(directory, 'speech.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-f',
      'lavfi',
      '-i',
      "flite=text='Could you go to the store please':voice=slt",
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=2',
      '-filter_complex',
      '[0:a]volume=2,aresample=16000[a];[1:a]volume=0.15,aresample=16000[b];[2:a]volume=2,aresample=16000[c];[a][b][c]concat=n=3:v=0:a=1[out]',
      '-map',
      '[out]',
      path,
    ]);
    const regions = await detectSpeechRegions({ path, inUs: 500_000, outUs: 6_000_000 });
    expect(regions?.length).toBeGreaterThan(0);
    expect(regions![0].startMs).toBeGreaterThanOrEqual(1400);
    expect(regions![0].startMs).toBeLessThan(2100);
    expect(regions!.at(-1)!.endMs).toBeLessThan(4000);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('纯音调没有讲话时返回空人声范围', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-subtitle-tone-'));
  try {
    const path = join(directory, 'tone.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=3',
      '-af',
      'volume=2',
      path,
    ]);
    expect(await detectSpeechRegions({ path, inUs: 0, outUs: 3_000_000 })).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
