import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { mkdir, unlink } from 'node:fs/promises';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import type { ProjectService } from '../projects/service';
import { assert, type GenerationResult } from '../../shared/domain';
import { probeMedia, resolveToolPath, runMediaTool } from '../media/process';
import {
  editContent,
  editDuration,
  programDuration,
  positionedClips,
  quantizedClips,
  isOverlayTrack,
  isVideoTrack,
  MAX_VIDEO_TRACKS,
  videoTrackNumber,
  type EditClip,
  type EditDocument,
  type EditOutput,
  type EditSource,
} from './types';
export const editSignature = (doc: Pick<EditDocument, 'clips' | 'spec'>) =>
  createHash('sha256').update(editContent(doc)).digest('hex');
/**
 * 同一段落的生成结果按生成时间编号（第 1 版、第 2 版…），供素材栏区分多次生成。
 * 生成时间相同时保持结果列表原有顺序（稳定排序）。
 */
function segmentResultVersions(
  results: Pick<GenerationResult, 'id' | 'segmentId' | 'createdAt'>[],
) {
  const versions = new Map<string, number>();
  const countBySegment = new Map<string, number>();
  const ordered = [...results].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  for (const result of ordered) {
    if (!result.segmentId) continue;
    const version = (countBySegment.get(result.segmentId) ?? 0) + 1;
    countBySegment.set(result.segmentId, version);
    versions.set(result.id, version);
  }
  return versions;
}
const micros = z.number().int().nonnegative();
const clipSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  track: z.enum(['video', 'video2', 'video3', 'music', 'sfx']),
  inUs: micros,
  outUs: micros,
  startUs: micros,
  volume: z.number().min(0).max(2),
});
export class EditingService {
  private waveforms = new Map<string, Promise<{ fileId: string }>>();
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private media: MediaStore,
    private notify: (event: unknown) => void,
  ) {
    for (const o of db.list<EditOutput>('edit_output'))
      if (o.status === 'running')
        db.put(
          'edit_output',
          o.id,
          { ...o, status: 'interrupted', error: '上次处理已中断，请重新生成。' },
          o.revision,
        );
  }
  get(videoId: string) {
    const w = this.projects.workspace(videoId);
    const signature = createHash('sha256')
      .update(
        JSON.stringify({
          spec: w.video.spec,
          segments: w.segments.map((s) => ({
            id: s.id,
            result: s.adoptedResultId,
            range: s.adoptedSelection,
            state: s.continuityState,
          })),
        }),
      )
      .digest('hex');
    let sources = this.db.list<EditSource>('edit_source', videoId);
    // 只登记当前段落的生成结果；重新规划或删除后被替换的段落（active 为 false）不进素材库。
    const activeSegmentIds = new Set(w.segments.map((segment) => segment.id));
    for (const r of w.results.filter(
      (r) => r.segmentId && r.info && activeSegmentIds.has(r.segmentId),
    ))
      if (!sources.some((s) => s.resultId === r.id)) {
        const segment = w.segments.find((s) => s.id === r.segmentId),
          durationUs = Math.round(r.info!.durationSeconds * 1e6);
        if (durationUs > 0)
          sources.push(
            this.db.put(
              'edit_source',
              randomUUID(),
              {
                videoId,
                fileId: r.fileId,
                title: segment?.title ?? '生成片段',
                kind: 'video' as const,
                durationUs,
                hasAudio: r.info!.hasAudio,
                resultId: r.id,
                segmentId: r.segmentId,
                defaultInUs: 0,
                defaultOutUs: durationUs,
              },
              0,
              videoId,
            ).data,
          );
      }
    const resultVersions = segmentResultVersions(w.results);
    sources = sources.map((source) => {
      const segment = source.resultId
        ? w.segments.find((s) => s.adoptedResultId === source.resultId)
        : undefined;
      const version = source.resultId ? resultVersions.get(source.resultId) : undefined;
      const annotated = version ? { ...source, version } : source;
      return segment?.adoptedSelection
        ? {
            ...annotated,
            defaultInUs: segment.adoptedSelection.inUs,
            defaultOutUs: segment.adoptedSelection.outUs,
          }
        : annotated;
    });
    const initialClips = quantizedClips(
      w.segments.flatMap((s) => {
        if (!s.adoptedResultId) return [];
        const source = sources.find(
          (r) => r.kind === 'video' && r.resultId === s.adoptedResultId && r.segmentId === s.id,
        );
        if (
          !source ||
          s.continuityState === 'needs_review' ||
          (w.video.productionMode === 'continuous' && s.continuityState !== 'confirmed')
        )
          return [];
        return [
          {
            id: randomUUID(),
            sourceId: source.id,
            track: 'video' as const,
            inUs: source.defaultInUs,
            outUs: source.defaultOutUs,
            startUs: 0,
            volume: 1,
          },
        ];
      }),
      w.video.spec.fps,
      sources,
    ).filter((c) => c.outUs > c.inUs);
    const existing = this.db.list<EditDocument>('edit', videoId)[0];
    const document =
      existing ??
      this.db.put(
        'edit',
        randomUUID(),
        {
          videoId,
          spec: w.video.spec,
          clips: positionedClips(initialClips),
          sourceSignature: signature,
        },
        0,
        videoId,
      ).data;
    // 素材库显示导入的文件和当前段落的结果；旧段落的结果只在已有剪辑仍用到时保留，
    // 视频轨可用“更新视频轨”换成当前采用的段落。
    const usedSourceIds = new Set(document.clips.map((clip) => clip.sourceId));
    const visibleSources = sources.filter(
      (source) =>
        !source.segmentId || activeSegmentIds.has(source.segmentId) || usedSourceIds.has(source.id),
    );
    return {
      document,
      sources: visibleSources,
      initialClips: positionedClips(initialClips),
      sourceSignature: signature,
      sourceChanged: document.sourceSignature !== signature,
      signature: editSignature(document),
      outputs: this.db.list<EditOutput>('edit_output', videoId),
    };
  }
  save(input: EditDocument): EditDocument {
    const old = this.db.require<EditDocument>('edit', input.id);
    assert(old.videoId === input.videoId, 'VIDEO_MISMATCH');
    assert(
      old.revision === input.revision,
      'REVISION_CONFLICT',
      '剪辑工程已更新，请重新打开后编辑。',
    );
    const currentSpec = this.projects.workspace(old.videoId).video.spec;
    assert(
      JSON.stringify(input.spec) === JSON.stringify(old.spec) ||
        JSON.stringify(input.spec) === JSON.stringify(currentSpec),
      'INVALID_SPEC',
      '请通过视频设置修改规格，再更新剪辑视频轨。',
    );
    const clips = z.array(clipSchema).max(1000).parse(input.clips),
      sources = this.db.list<EditSource>('edit_source', input.videoId),
      ids = new Set<string>();
    const videoTrackCount = input.videoTrackCount ?? 1;
    assert(
      Number.isInteger(videoTrackCount) &&
        videoTrackCount >= 1 &&
        videoTrackCount <= MAX_VIDEO_TRACKS,
      'INVALID_TRACK_COUNT',
      '视频轨数量超出范围。',
    );
    for (const c of clips) {
      assert(
        videoTrackNumber(c.track) <= videoTrackCount,
        'INVALID_TRACK',
        '片段所在视频轨不存在。',
      );
      const source = sources.find((s) => s.id === c.sourceId);
      assert(source, 'INVALID_SOURCE', '素材不属于当前视频。');
      assert(!ids.has(c.id), 'DUPLICATE_CLIP');
      ids.add(c.id);
      assert(
        c.outUs > c.inUs && c.outUs <= source.durationUs,
        'INVALID_RANGE',
        '裁剪区间超出素材范围。',
      );
      assert(
        isVideoTrack(c.track) ? source.kind === 'video' : source.kind === 'audio',
        'INVALID_TRACK',
      );
      this.media.resolve(source.fileId);
    }
    const normalized = quantizedClips(clips, input.spec.fps, sources);
    assert(
      normalized.every((c) => c.outUs > c.inUs),
      'INVALID_RANGE',
      '视频片段至少需要保留一帧。',
    );
    assert(
      editDuration(clips) <= 6 * 3600 * 1e6 && clips.every((c) => c.startUs <= 6 * 3600 * 1e6),
      'INVALID_DURATION',
      '剪辑时长超出支持范围。',
    );
    // 规格只能是已有快照或当前项目规格（前面已校验）。
    // 只有一条视频轨时不写 videoTrackCount，保持旧数据形态。
    const { videoTrackCount: _previousCount, ...oldFields } = old;
    const saved = this.db.put(
      'edit',
      old.id,
      {
        ...oldFields,
        ...(videoTrackCount > 1 ? { videoTrackCount } : {}),
        spec: input.spec,
        clips: normalized,
        sourceSignature:
          typeof input.sourceSignature === 'string' ? input.sourceSignature : old.sourceSignature,
      },
      old.revision,
    ).data;
    this.notify({ type: 'editing.updated', payload: { videoId: old.videoId } });
    return saved;
  }
  /** 版本选择弹窗加入素材栏，或把手动加入的素材移出素材栏；只改显示标记，不删除生成结果。 */
  setInLibrary(input: { videoId: string; sourceIds: string[]; inLibrary: boolean }) {
    const sourceIds = z.array(z.string().min(1)).max(1000).parse(input.sourceIds);
    assert(typeof input.inLibrary === 'boolean', 'INVALID_INPUT');
    // 先全部校验再写入，避免部分素材已改、部分报错。
    const sources = sourceIds.map((sourceId) => {
      const source = this.db.require<EditSource>('edit_source', sourceId);
      assert(source.videoId === input.videoId, 'INVALID_SOURCE', '素材不属于当前视频。');
      return source;
    });
    for (const source of sources)
      this.db.put(
        'edit_source',
        source.id,
        { ...source, inLibrary: input.inLibrary },
        source.revision,
      );
    this.notify({ type: 'editing.updated', payload: { videoId: input.videoId } });
  }
  waveform(input: { sourceId: string }) {
    const pending = this.waveforms.get(input.sourceId);
    if (pending) return pending;
    const task = this.createWaveform(input.sourceId).finally(() =>
      this.waveforms.delete(input.sourceId),
    );
    this.waveforms.set(input.sourceId, task);
    return task;
  }
  private async createWaveform(sourceId: string) {
    const source = this.db.require<EditSource>('edit_source', sourceId);
    assert(source.kind === 'audio', 'INVALID_MEDIA');
    const cached = this.db.get<{ fileId: string }>('edit_waveform', `waveform-${sourceId}`);
    if (cached) {
      try {
        this.media.resolve(cached.data.fileId);
        return cached.data;
      } catch {}
    }
    await mkdir(this.media.root, { recursive: true });
    const path = join(this.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-i',
        this.media.resolve(source.fileId),
        '-filter_complex',
        'aformat=channel_layouts=mono,showwavespic=s=1200x64:colors=0x65b881',
        '-frames:v',
        '1',
        path,
      ]);
      const file = await this.media.register(path);
      return this.db.put('edit_waveform', `waveform-${sourceId}`, { fileId: file.id }).data;
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  }
  async import(input: { videoId: string; path?: string; kind: 'video' | 'audio' }) {
    this.projects.workspace(input.videoId);
    assert(input.path, 'INVALID_PATH');
    assert(input.kind === 'video' || input.kind === 'audio', 'INVALID_MEDIA');
    let durationUs: number, hasAudio: boolean;
    if (input.kind === 'video') {
      const info = await probeMedia(input.path);
      durationUs = Math.round(info.durationSeconds * 1e6);
      hasAudio = info.hasAudio;
    } else {
      const data = JSON.parse(
        await runMediaTool(resolveToolPath('ffprobe'), [
          '-v',
          'error',
          '-show_streams',
          '-show_format',
          '-of',
          'json',
          input.path,
        ]),
      );
      assert(
        data.streams?.some((s: any) => s.codec_type === 'audio'),
        'INVALID_MEDIA',
        '请选择包含音频的文件。',
      );
      durationUs = Math.round(Number(data.format?.duration) * 1e6);
      hasAudio = true;
    }
    assert(
      Number.isSafeInteger(durationUs) && durationUs > 0,
      'INVALID_MEDIA',
      '素材时长不可读取。',
    );
    const file = await this.media.importFile(input.path);
    return this.db.put(
      'edit_source',
      randomUUID(),
      {
        videoId: input.videoId,
        fileId: file.id,
        title: basename(input.path),
        kind: input.kind,
        durationUs,
        hasAudio,
        defaultInUs: 0,
        defaultOutUs: durationUs,
      },
      0,
      input.videoId,
    ).data as EditSource;
  }
  render(input: { videoId: string; expectedRevision: number; purpose: 'preview' | 'export' }) {
    assert(input.purpose === 'preview' || input.purpose === 'export', 'INVALID_PURPOSE');
    const state = this.get(input.videoId),
      doc = state.document;
    assert(
      doc.revision === input.expectedRevision,
      'REVISION_CONFLICT',
      '剪辑已更新，请保存后重试。',
    );
    assert(editDuration(doc.clips) > 0, 'EMPTY_EDIT', '请先添加视频片段。');
    const cached = state.outputs.find(
      (o) =>
        o.signature === state.signature &&
        o.purpose === input.purpose &&
        ['running', 'succeeded'].includes(o.status),
    );
    if (cached) {
      if (cached.fileId) this.media.resolve(cached.fileId);
      return cached;
    }
    assert(
      !state.outputs.some((o) => o.status === 'running'),
      'JOB_ACTIVE',
      '已有预览或成片正在处理。',
    );
    const output = this.db.put(
      'edit_output',
      randomUUID(),
      {
        videoId: doc.videoId,
        editId: doc.id,
        editRevision: doc.revision,
        signature: state.signature,
        purpose: input.purpose,
        status: 'running' as const,
      },
      0,
      doc.videoId,
    ).data;
    void this.execute(structuredClone(doc), state.sources, output).catch(() => {});
    return output;
  }
  private async execute(doc: EditDocument, sources: EditSource[], output: EditOutput) {
    const update = (patch: Partial<EditOutput>) => {
      const old = this.db.require<EditOutput>('edit_output', output.id);
      this.db.put('edit_output', old.id, { ...old, ...patch }, old.revision);
      this.notify({ type: 'editing.updated', payload: { videoId: doc.videoId } });
    };
    let path = '';
    try {
      // 成片时长包含超出 V1 结尾的上层片段；V1 之后用黑场和静音补齐，上层画面叠在黑场上。
      const duration = programDuration(doc.clips) / 1e6,
        mainLength = editDuration(doc.clips) / 1e6,
        padLength = duration - mainLength,
        clips = positionedClips(doc.clips),
        videos = clips.filter((c) => c.track === 'video'),
        audio = clips.filter((c) => !isVideoTrack(c.track) && c.startUs / 1e6 < duration),
        args = ['-y', '-copyts'];
      // 上层片段：开始时间早于成片结尾才参与合成；按 V2、V3 的顺序叠加，同轨按开始时间。
      const overlays = clips
        .filter((c) => isOverlayTrack(c.track) && c.startUs / 1e6 < duration)
        .sort(
          (left, right) =>
            videoTrackNumber(left.track) - videoTrackNumber(right.track) ||
            left.startUs - right.startUs,
        );
      const ordered = [...videos, ...overlays, ...audio];
      const media = await Promise.all(
        ordered.map(async (c) => {
          const s = sources.find((s) => s.id === c.sourceId)!;
          const path = this.media.resolve(s.fileId);
          return { source: s, path, info: s.kind === 'video' ? await probeMedia(path) : undefined };
        }),
      );
      for (const m of media) args.push('-i', m.path);
      const filters: string[] = [],
        { width, height, fps } = doc.spec;
      videos.forEach((c, i) => {
        const start = c.inUs / 1e6,
          end = c.outUs / 1e6,
          frames = Math.round((end - start) * fps),
          length = frames / fps;
        filters.push(
          `[${i}:v]setpts=PTS-STARTPTS,trim=start=${start}:end=${end},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${frames},setpts=N/(${fps}*TB)[v${i}]`,
        );
        filters.push(
          media[i].source.hasAudio
            ? `[${i}:a]asetpts=PTS-${(media[i].info?.startSeconds ?? 0) + start}/TB,atrim=start=0,aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${length},asetpts=PTS-STARTPTS,volume=${c.volume}[a${i}]`
            : `anullsrc=r=48000:cl=stereo,atrim=duration=${length},asetpts=PTS-STARTPTS[a${i}]`,
        );
      });
      const segments = videos.map((_, i) => `[v${i}][a${i}]`);
      if (padLength > 0) {
        filters.push(
          `color=c=black:s=${width}x${height}:r=${fps}:d=${padLength},setsar=1,format=yuv420p[vpad]`,
          `anullsrc=r=48000:cl=stereo,atrim=duration=${padLength},aformat=sample_fmts=fltp:channel_layouts=stereo[apad]`,
        );
        segments.push('[vpad][apad]');
      }
      filters.push(
        segments.join('') +
          `concat=n=${segments.length}:v=1:a=1[${overlays.length ? 'base' : 'video'}][original]`,
      );
      // 上层画面只在自己的时段内盖住下层；超出成片结尾的部分由 -t 截掉。
      // 上层原声只在音量大于 0 且素材有音轨时参与混音，写法与音轨片段一致。
      const mixInputs: string[] = [];
      overlays.forEach((c, k) => {
        const i = videos.length + k;
        const start = c.startUs / 1e6;
        const end = start + (c.outUs - c.inUs) / 1e6;
        const below = k === 0 ? 'base' : `ov${k - 1}`;
        const output = k === overlays.length - 1 ? 'video' : `ov${k}`;
        filters.push(
          `[${i}:v]setpts=PTS-STARTPTS,trim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps},setpts=PTS+${start}/TB[o${k}]`,
        );
        filters.push(
          `[${below}][o${k}]overlay=enable='between(t,${start},${end})':eof_action=pass[${output}]`,
        );
        if (c.volume > 0 && media[i].source.hasAudio) {
          filters.push(
            `[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${c.volume},adelay=${c.startUs / 1000}:all=1[ova${k}]`,
          );
          mixInputs.push(`[ova${k}]`);
        }
      });
      audio.forEach((c, j) => {
        const i = videos.length + overlays.length + j;
        filters.push(
          `[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${c.volume},adelay=${c.startUs / 1000}:all=1[m${j}]`,
        );
      });
      filters.push(
        '[original]' +
          mixInputs.join('') +
          audio.map((_, i) => `[m${i}]`).join('') +
          `amix=inputs=${mixInputs.length + audio.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=true[audio]`,
      );
      await mkdir(this.media.root, { recursive: true });
      path = join(this.media.root, randomUUID() + '.mp4');
      args.push(
        '-filter_complex',
        filters.join(';'),
        '-map',
        '[video]',
        '-map',
        '[audio]',
        '-t',
        String(duration),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        path,
      );
      await runMediaTool(resolveToolPath('ffmpeg'), args);
      const info = await probeMedia(path),
        file = await this.media.register(path);
      path = '';
      update({
        status: 'succeeded',
        fileId: file.id,
        durationUs: Math.round(info.durationSeconds * 1e6),
      });
    } catch (error) {
      update({ status: 'failed', error: error instanceof Error ? error.message : '成片处理失败' });
      throw error;
    } finally {
      if (path) await unlink(path).catch(() => {});
    }
  }
}
