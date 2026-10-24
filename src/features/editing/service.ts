import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { mkdir, unlink } from 'node:fs/promises';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import type { ProjectService } from '../projects/service';
import { assert } from '../../shared/domain';
import { probeMedia, resolveToolPath, runMediaTool } from '../media/process';
import {
  editContent,
  editDuration,
  positionedClips,
  quantizedClips,
  type EditClip,
  type EditDocument,
  type EditOutput,
  type EditSource,
} from './types';
export const editSignature = (doc: Pick<EditDocument, 'clips' | 'spec'>) =>
  createHash('sha256').update(editContent(doc)).digest('hex');
const micros = z.number().int().nonnegative();
const clipSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  track: z.enum(['video', 'music', 'sfx']),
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
    for (const r of w.results.filter((r) => r.segmentId && r.info))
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
    sources = sources.map((source) => {
      const segment = source.resultId
        ? w.segments.find((s) => s.adoptedResultId === source.resultId)
        : undefined;
      return segment?.adoptedSelection
        ? {
            ...source,
            defaultInUs: segment.adoptedSelection.inUs,
            defaultOutUs: segment.adoptedSelection.outUs,
          }
        : source;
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
    return {
      document,
      sources,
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
    for (const c of clips) {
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
        c.track === 'video' ? source.kind === 'video' : source.kind === 'audio',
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
    // Only the existing snapshot or the current validated project spec may be used.
    const saved = this.db.put(
      'edit',
      old.id,
      {
        ...old,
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
      const duration = editDuration(doc.clips) / 1e6,
        clips = positionedClips(doc.clips),
        videos = clips.filter((c) => c.track === 'video'),
        audio = clips.filter((c) => c.track !== 'video' && c.startUs / 1e6 < duration),
        ordered = [...videos, ...audio],
        args = ['-y', '-copyts'];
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
      filters.push(
        videos.map((_, i) => `[v${i}][a${i}]`).join('') +
          `concat=n=${videos.length}:v=1:a=1[video][original]`,
      );
      audio.forEach((c, j) => {
        const i = videos.length + j;
        filters.push(
          `[${i}:a]asetpts=PTS-STARTPTS,atrim=start=${c.inUs / 1e6}:end=${c.outUs / 1e6},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${c.volume},adelay=${c.startUs / 1000}:all=1[m${j}]`,
        );
      });
      filters.push(
        '[original]' +
          audio.map((_, i) => `[m${i}]`).join('') +
          `amix=inputs=${audio.length + 1}:duration=first:normalize=0,alimiter=limit=0.95:level=false:latency=true[audio]`,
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
