import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { MediaStore } from '../../src/storage/media-store';
import { MediaService } from '../../src/features/media/service';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';

async function withMedia(
  run: (input: { root: string; store: MediaStore; service: MediaService }) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'mk-strips-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  const store = new MediaStore(db, root);
  const service = new MediaService(db, store);
  try {
    await run({ root, store, service });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}

async function makeClip(path: string, seconds: number, audio: boolean) {
  const audioInput = audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`] : [];
  const audioCodec = audio ? ['-c:a', 'aac'] : [];
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=320x180:r=24',
    ...audioInput,
    '-t',
    String(seconds),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    ...audioCodec,
    path,
  ]);
}

test('filmstrip 每秒一帧拼成长条图，结果缓存，缓存文件丢失后重新生成', async () =>
  withMedia(async ({ root, store, service }) => {
    const clipPath = join(root, 'clip.mp4');
    await makeClip(clipPath, 2.4, false);
    const file = await store.register(clipPath);
    const strip = await service.filmstrip({ fileId: file.id });
    expect(strip.frames).toBe(3);
    expect(strip.frameHeight).toBe(48);
    expect(strip.intervalUs).toBe(1_000_000);
    const info = await probeMedia(store.resolve(strip.fileId));
    expect(info.width).toBe(strip.frameWidth * 3);
    expect((await service.filmstrip({ fileId: file.id })).fileId).toBe(strip.fileId);
    unlinkSync(store.resolve(strip.fileId));
    expect((await service.filmstrip({ fileId: file.id })).fileId).not.toBe(strip.fileId);
  }));

test('waveform 每秒 50 个归一化峰值，无音轨时返回空数组', async () =>
  withMedia(async ({ root, store, service }) => {
    const withAudio = join(root, 'tone.mp4');
    const silent = join(root, 'silent.mp4');
    await makeClip(withAudio, 1, true);
    await makeClip(silent, 1, false);
    const toneFile = await store.register(withAudio);
    const silentFile = await store.register(silent);
    const wave = await service.waveform({ fileId: toneFile.id });
    expect(wave.peaksPerSecond).toBe(50);
    expect(wave.peaks.length).toBeGreaterThanOrEqual(48);
    expect(wave.peaks.length).toBeLessThanOrEqual(52);
    expect(wave.peaks.every((peak) => peak >= 0 && peak <= 1)).toBe(true);
    expect(Math.max(...wave.peaks)).toBeGreaterThan(0.1);
    expect(await service.waveform({ fileId: toneFile.id })).toEqual(wave);
    expect((await service.waveform({ fileId: silentFile.id })).peaks).toEqual([]);
  }));

// 整片监视器用 media.preview 取播放地址；纯音频文件没有画面，不能因探测画面失败而报错。
test('media.preview 对纯音频文件直接返回播放地址', async () =>
  withMedia(async ({ root, store, service }) => {
    const music = join(root, 'music.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:duration=1',
      music,
    ]);
    const file = await store.register(music);
    const preview = await service.preview({ fileId: file.id });
    expect(preview.url).toBe(`studio-media://media/${file.id}`);
    expect(preview.image).toBe(false);
  }));
