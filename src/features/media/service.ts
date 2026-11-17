import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import { assert, type GenerationResult, type MediaFile } from '../../shared/domain';
import { probeMedia, resolveToolPath, runMediaTool, runMediaToolToFile } from './process';

export interface Filmstrip {
  fileId: string;
  // 单帧在长条图里的像素宽高。
  frameWidth: number;
  frameHeight: number;
  // 相邻两帧对应的素材时间间隔（微秒）。
  intervalUs: number;
  frames: number;
}

export interface Waveform {
  peaksPerSecond: number;
  // 每个时间片的绝对值峰值，归一化到 0–1。
  peaks: number[];
}

const FILMSTRIP_HEIGHT = 48;
const PEAKS_PER_SECOND = 50;
// 波形解码用 8kHz 单声道，每 160 个采样（20ms）取一个峰值。
const WAVEFORM_SAMPLE_RATE = 8000;
const SAMPLES_PER_PEAK = WAVEFORM_SAMPLE_RATE / PEAKS_PER_SECOND;

export class MediaService {
  // 缩略图、缩略图条、波形都要调用 ffmpeg，串行执行避免同时打开过多进程；
  // 同一个请求还在进行时直接复用它的结果。
  private pending = new Map<string, Promise<unknown>>();
  private mediaQueue: Promise<unknown> = Promise.resolve();
  constructor(
    private db: StudioDb,
    private media: MediaStore,
  ) {}
  private queued<T>(key: string, create: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing as Promise<T>;
    const task = this.mediaQueue.then(create).finally(() => this.pending.delete(key));
    this.mediaQueue = task.catch(() => {});
    this.pending.set(key, task);
    return task;
  }
  thumbnail(input: { fileId: string }): Promise<{ fileId: string }> {
    return this.queued(`thumbnail-${input.fileId}`, () => this.createThumbnail(input.fileId));
  }
  /** 删除与派生文件生成串行执行，避免首帧尚未落盘时清理遗漏。 */
  withExclusiveAccess<T>(action: () => Promise<T>): Promise<T> {
    return this.queued(`cleanup-${randomUUID()}`, action);
  }
  filmstrip(input: { fileId: string }): Promise<Filmstrip> {
    return this.queued(`filmstrip-${input.fileId}`, () => this.createFilmstrip(input.fileId));
  }
  waveform(input: { fileId: string }): Promise<Waveform> {
    return this.queued(`waveform-${input.fileId}`, () => this.createWaveform(input.fileId));
  }
  // 时间轴视频片段的背景：每秒抽一帧、高 48px，横向拼成一张图；片段按入点截取对应部分。
  private async createFilmstrip(id: string): Promise<Filmstrip> {
    const path = this.media.resolve(id);
    const key = `filmstrip-${id}`;
    const cached = this.db.get<Filmstrip>('filmstrip', key);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return pickFilmstrip(cached.data);
      } catch {}
    }
    const info = await probeMedia(path);
    const frames = Math.max(1, Math.ceil(info.durationSeconds));
    const output = join(this.media.root, randomUUID() + '.jpg');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-i',
      path,
      '-an',
      '-vf',
      `fps=1,scale=-2:${FILMSTRIP_HEIGHT},tile=${frames}x1`,
      '-frames:v',
      '1',
      '-q:v',
      '4',
      output,
    ]);
    const image = await this.media.register(output, undefined, { category: '缓存' });
    const imageInfo = await probeMedia(this.media.resolve(image.id));
    const strip: Filmstrip = {
      fileId: image.id,
      frameWidth: imageInfo.width / frames,
      frameHeight: imageInfo.height,
      intervalUs: 1_000_000,
      frames,
    };
    this.db.put('filmstrip', key, strip);
    return strip;
  }
  // 时间轴音频片段的波形：解码成 8kHz 单声道 16 位 PCM，每 20ms 取绝对值峰值。
  private async createWaveform(id: string): Promise<Waveform> {
    const path = this.media.resolve(id);
    const key = `waveform-${id}`;
    const cached = this.db.get<Waveform>('waveform', key);
    if (cached) return { peaksPerSecond: cached.data.peaksPerSecond, peaks: cached.data.peaks };
    const streams = await runMediaTool(resolveToolPath('ffprobe'), [
      '-v',
      'error',
      '-select_streams',
      'a',
      '-show_entries',
      'stream=index',
      '-of',
      'csv=p=0',
      path,
    ]);
    let peaks: number[] = [];
    if (streams.trim()) {
      const output = join(this.media.root, randomUUID() + '.pcm');
      try {
        await runMediaToolToFile(
          resolveToolPath('ffmpeg'),
          [
            '-v',
            'error',
            '-i',
            path,
            '-map',
            '0:a:0',
            '-ac',
            '1',
            '-ar',
            String(WAVEFORM_SAMPLE_RATE),
            '-f',
            's16le',
            'pipe:1',
          ],
          output,
        );
        peaks = pcmPeaks(readFileSync(output));
      } finally {
        rmSync(output, { force: true });
      }
    }
    const waveform: Waveform = { peaksPerSecond: PEAKS_PER_SECOND, peaks };
    this.db.put('waveform', key, waveform);
    return waveform;
  }
  private async createThumbnail(id: string): Promise<{ fileId: string }> {
    const path = this.media.resolve(id),
      file = this.db.require<MediaFile>('file', id);
    if (file.mime.startsWith('image/')) return { fileId: id };
    const key = `thumbnail-${id}`,
      cached = this.db.get<{ fileId: string }>('thumbnail', key);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return { fileId: cached.data.fileId };
      } catch {}
    }
    const output = join(this.media.root, randomUUID() + '.jpg');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-i',
      path,
      '-frames:v',
      '1',
      '-vf',
      "scale=w='min(320,iw)':h=-2",
      '-q:v',
      '3',
      output,
    ]);
    const thumbnail = await this.media.register(output, undefined, { category: '缓存' });
    this.db.put('thumbnail', key, { fileId: thumbnail.id });
    return { fileId: thumbnail.id };
  }
  preview(input: { resultId?: string; fileId?: string; forceProxy?: boolean }) {
    return this.queued(`preview-${input.fileId ?? input.resultId}-${!!input.forceProxy}`, () =>
      this.createPreview(input),
    );
  }
  private async createPreview(input: { resultId?: string; fileId?: string; forceProxy?: boolean }) {
    const id =
      input.fileId ??
      (input.resultId
        ? this.db.require<GenerationResult>('result', input.resultId).fileId
        : undefined);
    assert(id, 'NOT_FOUND');
    const path = this.media.resolve(id),
      file = this.db.require<MediaFile>('file', id);
    if (file.mime.startsWith('image/'))
      return { fileId: id, url: `studio-media://media/${id}`, image: true };
    // 纯音频文件（配乐、音效）浏览器可直接播放；probeMedia 要求有画面，不能对它探测。
    if (file.mime.startsWith('audio/'))
      return { fileId: id, url: `studio-media://media/${id}`, image: false };
    const info = await probeMedia(path);
    if (
      !input.forceProxy &&
      ['h264', 'vp8', 'vp9', 'av1'].includes(info.videoCodec) &&
      ['.mp4', '.webm'].includes(extname(path))
    )
      return { fileId: id, url: `studio-media://media/${id}`, image: false };
    const cached = this.db.get<{ fileId: string }>('preview', `preview-${id}`);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return {
          fileId: cached.data.fileId,
          url: `studio-media://media/${cached.data.fileId}`,
          image: false,
        };
      } catch {}
    }
    const proxy = join(this.media.root, randomUUID() + '.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-i',
      path,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      proxy,
    ]);
    const out = await this.media.register(proxy, undefined, { category: '缓存' });
    this.db.put('preview', `preview-${id}`, { fileId: out.id });
    return { fileId: out.id, url: `studio-media://media/${out.id}`, image: false };
  }
}

// 16 位小端 PCM 按每 SAMPLES_PER_PEAK 个采样取绝对值最大值，归一化并保留 3 位小数。
function pcmPeaks(buffer: Buffer): number[] {
  const sampleCount = Math.floor(buffer.length / 2);
  const peaks: number[] = [];
  for (let start = 0; start < sampleCount; start += SAMPLES_PER_PEAK) {
    const end = Math.min(sampleCount, start + SAMPLES_PER_PEAK);
    let peak = 0;
    for (let index = start; index < end; index += 1) {
      peak = Math.max(peak, Math.abs(buffer.readInt16LE(index * 2)));
    }
    peaks.push(Math.round((Math.min(peak, 32768) / 32768) * 1000) / 1000);
  }
  return peaks;
}

// 数据库读出的记录带有 id、revision 等字段，只返回接口约定的部分。
function pickFilmstrip(stored: Filmstrip): Filmstrip {
  return {
    fileId: stored.fileId,
    frameWidth: stored.frameWidth,
    frameHeight: stored.frameHeight,
    intervalUs: stored.intervalUs,
    frames: stored.frames,
  };
}
