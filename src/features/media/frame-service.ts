import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import type { StudioDb } from '../../storage/database';
import type { AssetService } from '../assets/service';
import {
  assert,
  type GenerationResult,
  type Job,
  type Video,
  type Asset,
  type AssetVersion,
  type Segment,
} from '../../shared/domain';
import type { FramePoint } from '../continuous/types';
import { resolveToolPath, runMediaTool, runMediaToolToFile } from './process';
interface FrameIndex {
  points: FramePoint[];
  originUs: number;
}
export class FrameService {
  private pending = new Map<
    string,
    Promise<{ point: FramePoint; asset: Asset; version: AssetVersion }>
  >();
  private indexing = new Map<string, Promise<FrameIndex>>();
  constructor(
    private db: StudioDb,
    private assets: AssetService,
  ) {}
  private result(videoId: string, resultId: string) {
    const v = this.db.require<Video>('video', videoId),
      r = this.db.require<GenerationResult>('result', resultId),
      job = this.db.require<Job>('job', r.jobId);
    assert(
      r.videoId === v.id && r.projectId === v.projectId && job.status === 'succeeded',
      'INVALID_MEDIA',
      '请选择当前视频成功生成的结果。',
    );
    this.assets.media.resolve(r.fileId);
    return { v, r };
  }
  async index(videoId: string, resultId: string): Promise<FrameIndex> {
    const { r } = this.result(videoId, resultId),
      cache = this.db.get<{ fileId: string }>('frame_index', `frame-index:${r.id}`)?.data;
    if (cache) {
      try {
        return JSON.parse(await readFile(this.assets.media.resolve(cache.fileId), 'utf8'));
      } catch {}
    }
    let task = this.indexing.get(r.id);
    if (!task) {
      task = this.buildIndex(r).finally(() => this.indexing.delete(r.id));
      this.indexing.set(r.id, task);
    }
    return task;
  }
  private async buildIndex(r: GenerationResult): Promise<FrameIndex> {
    await mkdir(this.assets.media.root, { recursive: true });
    const output = join(this.assets.media.root, randomUUID() + '.frames.json');
    try {
      await runMediaToolToFile(
        resolveToolPath('ffprobe'),
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_frames',
          '-show_entries',
          'frame=best_effort_timestamp_time,duration_time,pkt_duration_time',
          '-of',
          'json',
          this.assets.media.resolve(r.fileId),
        ],
        output,
      );
      const raw = JSON.parse(await readFile(output, 'utf8')).frames as {
        best_effort_timestamp_time?: string;
        duration_time?: string;
        pkt_duration_time?: string;
      }[];
      assert(
        raw?.length && raw.every((f) => Number.isFinite(Number(f.best_effort_timestamp_time))),
        'INVALID_MEDIA',
        '无法读取准确帧时间戳。',
      );
      const originUs = Math.round(Number(raw[0].best_effort_timestamp_time) * 1e6),
        points = raw.map((f, index) => {
          const ptsUs = Math.round(Number(f.best_effort_timestamp_time) * 1e6) - originUs,
            next = raw[index + 1];
          const endUs = next
            ? Math.round(Number(next.best_effort_timestamp_time) * 1e6) - originUs
            : ptsUs +
              Math.round(
                Number(f.duration_time ?? f.pkt_duration_time ?? 1 / (r.info?.fps || 24)) * 1e6,
              );
          assert(ptsUs >= 0 && endUs > ptsUs, 'INVALID_MEDIA', '视频帧时间戳不连续。');
          return { index, ptsUs, endUs };
        });
      const data = { points, originUs };
      const { writeFile } = await import('node:fs/promises');
      await writeFile(output, JSON.stringify(data));
      const file = await this.assets.media.register(output, undefined, { category: '缓存' });
      this.db.put('frame_index', `frame-index:${r.id}`, { fileId: file.id });
      return data;
    } catch (e) {
      await unlink(output).catch(() => {});
      throw e;
    }
  }
  async page(input: {
    videoId: string;
    resultId: string;
    aroundIndex?: number;
    atUs?: number;
    limit?: number;
  }) {
    const data = await this.index(input.videoId, input.resultId),
      limit = Math.min(120, Math.max(1, input.limit ?? 60));
    assert(Number.isInteger(limit), 'INVALID_FRAME');
    const found =
        input.atUs !== undefined
          ? data.points.findIndex((p) => p.endUs > input.atUs!)
          : (input.aroundIndex ?? 0),
      center = found < 0 ? data.points.length - 1 : found;
    assert(Number.isInteger(center) && center >= 0 && center < data.points.length, 'INVALID_FRAME');
    const start = Math.max(0, Math.min(center - Math.floor(limit / 2), data.points.length - limit));
    return { points: data.points.slice(start, start + limit), total: data.points.length };
  }
  async extract(input: { videoId: string; resultId: string; index: number }) {
    this.result(input.videoId, input.resultId);
    const key = `frame:${input.resultId}:${input.index}`;
    let task = this.pending.get(key);
    if (!task) {
      task = this.doExtract(input, key).finally(() => this.pending.delete(key));
      this.pending.set(key, task);
    }
    return task;
  }
  private async doExtract(
    input: { videoId: string; resultId: string; index: number },
    key: string,
  ) {
    const { v, r } = this.result(input.videoId, input.resultId),
      data = await this.index(v.id, r.id);
    assert(
      Number.isInteger(input.index) && input.index >= 0 && input.index < data.points.length,
      'INVALID_FRAME',
      '选帧位置无效。',
    );
    const point = data.points[input.index];
    const cache = this.db.get<{ assetId: string; versionId: string }>('selected_frame', key)?.data;
    if (cache) {
      try {
        const asset = this.db.require<Asset>('asset', cache.assetId),
          version = this.db.require<AssetVersion>('asset_version', cache.versionId);
        this.assets.media.resolve(version.fileId);
        return { point, asset, version };
      } catch {}
    }
    const path = join(this.assets.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-i',
        this.assets.media.resolve(r.fileId),
        '-vf',
        `select=eq(n\\,${input.index})`,
        '-frames:v',
        '1',
        '-fps_mode',
        'passthrough',
        path,
      ]);
      this.result(v.id, r.id);
      const file = await this.assets.media.register(path, undefined, {
        projectId: v.projectId,
        videoId: v.id,
      });
      // 名称和说明会显示在引用标签里，也会作为素材简介交给提示词改写，所以写来源段落和时间，不写记录编号。
      const segment = r.segmentId ? this.db.get<Segment>('segment', r.segmentId)?.data : undefined;
      const seconds = (point.ptsUs / 1e6).toFixed(2);
      const sourceTitle = segment?.title.trim();
      return this.db.transaction(() => {
        const asset = this.assets.create({
            projectId: v.projectId,
            videoId: v.id,
            type: 'frame',
            name: sourceTitle ? `${sourceTitle} · ${seconds} 秒` : `截取帧 ${input.index + 1}`,
            description: sourceTitle
              ? `从“${sourceTitle}”的视频第 ${seconds} 秒截取的画面。`
              : `从视频第 ${seconds} 秒截取的画面。`,
          }),
          version = this.db.put(
            'asset_version',
            randomUUID(),
            {
              assetId: asset.id,
              projectId: v.projectId,
              fileId: file.id,
              sourceJobId: r.jobId,
              sourceResultId: r.id,
              sourceFramePoint: point,
            },
            0,
            asset.id,
          ).data as AssetVersion;
        this.db.put('selected_frame', key, { assetId: asset.id, versionId: version.id });
        return { point, asset, version };
      });
    } catch (e) {
      await unlink(path).catch(() => {});
      throw e;
    }
  }
  async assertSelection(videoId: string, resultId: string, range: { inUs: number; outUs: number }) {
    const { points } = await this.index(videoId, resultId);
    assert(
      Number.isSafeInteger(range.inUs) &&
        Number.isSafeInteger(range.outUs) &&
        range.inUs < range.outUs &&
        points.some((p) => p.ptsUs === range.inUs) &&
        points.some((p) => p.endUs === range.outUs),
      'INVALID_RANGE',
      '采用区间必须使用视频的有效帧边界。',
    );
  }
}
