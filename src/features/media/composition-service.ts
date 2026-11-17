import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, rename, unlink } from 'node:fs/promises';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import type { ProjectService } from '../projects/service';
import { buildCompositionPlan, buildSeamPreviewPlan, planSignature } from './composition-plan';
import {
  assert,
  type Video,
  type Composition,
  type GenerationResult,
  type VideoSpec,
} from '../../shared/domain';
import { probeMedia, runMediaTool, resolveToolPath } from './process';
export interface CompositionPlan {
  videoId: string;
  resultIds: string[];
  spec: VideoSpec;
  estimatedSeconds: number;
  items?: import('../../shared/domain').CompositionItem[];
  purpose?: 'preview' | 'export';
}
export class CompositionService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private media: MediaStore,
    private notify: (event: unknown) => void,
  ) {
    for (const c of db.list<Composition>('composition'))
      if (['running', 'created'].includes(c.status))
        db.put(
          'composition',
          c.id,
          { ...c, status: 'interrupted', error: '上次本地导出被中断，请重新生成成片。' },
          c.revision,
        );
  }
  prepare(videoId: string): CompositionPlan {
    const w = this.projects.workspace(videoId);
    if (w.video.productionMode === 'continuous') {
      const plan = buildCompositionPlan(w);
      for (const item of plan.items!)
        this.media.resolve(this.db.require<GenerationResult>('result', item.resultId).fileId);
      return plan;
    }
    assert(
      w.video.stageStates.review === 'confirmed',
      'REVIEW_UNCONFIRMED',
      '请先验收并确认全部镜头。',
    );
    const resultIds = w.segments.map((s) => {
      assert(s.adoptedResultId, 'RESULT_NOT_ADOPTED', '请先为每个段落采用一个生成结果。');
      return s.adoptedResultId;
    });
    let estimatedSeconds = 0;
    let base: { width: number; height: number } | undefined;
    for (const id of resultIds) {
      const r = this.db.require<GenerationResult>('result', id);
      assert(r.videoId === videoId, 'VIDEO_MISMATCH');
      this.media.resolve(r.fileId);
      if (r.info) {
        const { width, height } = r.info;
        if (!base) base = { width, height };
        estimatedSeconds += r.info.durationSeconds;
      }
    }
    const spec = { ...w.video.spec };
    if (base) {
      const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a),
        divisor = gcd(base.width, base.height);
      spec.width = base.width;
      spec.height = base.height;
      spec.aspectRatio = `${base.width / divisor}:${base.height / divisor}`;
    }
    return { videoId, resultIds, spec, estimatedSeconds };
  }
  render(input: { videoId: string }) {
    const plan = this.prepare(input.videoId);
    assert(
      !this.db
        .list<Composition>('composition', input.videoId)
        .some((c) => ['created', 'running'].includes(c.status)),
      'JOB_ACTIVE',
      '已有成片正在处理。',
    );
    const c = this.create(plan);
    void this.execute(plan, c).catch(() => {});
    return c;
  }
  preview(input: { videoId: string; segmentId?: string }) {
    const plan = input.segmentId
      ? buildSeamPreviewPlan({
          workspace: this.projects.workspace(input.videoId),
          segmentId: input.segmentId,
        })
      : this.prepare(input.videoId);
    plan.purpose = 'preview';
    const signature = planSignature(plan),
      cached = this.db
        .list<Composition>('composition', input.videoId)
        .find(
          (c) =>
            c.purpose === 'preview' &&
            c.sourceSignature === signature &&
            ['created', 'running', 'succeeded'].includes(c.status),
        );
    if (cached) {
      if (cached.fileId) this.media.resolve(cached.fileId);
      return cached;
    }
    const c = this.create(plan);
    void this.execute(plan, c).catch(() => {});
    return c;
  }
  private create(plan: CompositionPlan): Composition {
    return this.db.put(
      'composition',
      randomUUID(),
      {
        videoId: plan.videoId,
        resultIds: plan.resultIds,
        items: plan.items,
        specSnapshot: structuredClone(plan.spec),
        purpose: plan.purpose ?? 'export',
        sourceSignature: planSignature(plan),
        status: 'created',
        confirmed: false,
      },
      0,
      plan.videoId,
    ).data as Composition;
  }
  async renderNow(plan: CompositionPlan) {
    return this.execute(plan, this.create(plan));
  }
  private async execute(plan: CompositionPlan, composition: Composition): Promise<Composition> {
    const update = (patch: Partial<Composition>) => {
      const current = this.db.require<Composition>('composition', composition.id);
      const c = this.db.put(
        'composition',
        current.id,
        { ...current, ...patch },
        current.revision,
      ).data;
      this.notify({ type: 'composition.updated', payload: { videoId: c.videoId } });
      return c;
    };
    let temp = '';
    try {
      update({ status: 'running' });
      const inputs = plan.resultIds.map((id) => this.db.require<GenerationResult>('result', id));
      if (inputs.length === 1) {
        const fileId = inputs[0].fileId,
          info = await probeMedia(this.media.resolve(fileId)),
          range = plan.items?.[0];
        if (
          (!range ||
            (range.inUs === 0 && Math.abs(range.outUs / 1e6 - info.durationSeconds) < 0.00001)) &&
          info.width === plan.spec.width &&
          info.height === plan.spec.height &&
          Math.abs(info.fps - plan.spec.fps) < 0.01
        )
          return update({ status: 'succeeded', fileId, info });
      }
      const paths = inputs.map((r) => this.media.resolve(r.fileId)),
        infos = await Promise.all(paths.map(probeMedia)),
        hasAudio = infos.some((i) => i.hasAudio),
        args = ['-y', '-copyts'];
      for (const path of paths) args.push('-i', path);
      const { width, height, fps } = plan.spec,
        filters: string[] = [];
      for (let i = 0; i < inputs.length; i++) {
        const item = plan.items?.find(
            (x) => x.resultId === plan.resultIds[i] && x.segmentId === plan.items?.[i]?.segmentId,
          ),
          start = (item?.inUs ?? 0) / 1e6,
          end = item ? item.outUs / 1e6 : infos[i].durationSeconds,
          duration = end - start;
        filters.push(
          `[${i}:v:0]setpts=PTS-STARTPTS,trim=start=${start}:end=${end},setpts=PTS-STARTPTS,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[v${i}]`,
        );
        if (hasAudio)
          filters.push(
            infos[i].hasAudio
              ? `[${i}:a:0]asetpts=PTS-${(infos[i].startSeconds ?? 0) + start}/TB,atrim=start=0,aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS[a${i}]`
              : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a${i}]`,
          );
      }
      filters.push(
        inputs.map((_, i) => `[v${i}]` + (hasAudio ? `[a${i}]` : '')).join('') +
          `concat=n=${inputs.length}:v=1:a=${hasAudio ? 1 : 0}[video]` +
          (hasAudio ? '[audio]' : ''),
      );
      args.push('-filter_complex', filters.join(';'), '-map', '[video]');
      if (hasAudio) args.push('-map', '[audio]', '-c:a', 'aac');
      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
      );
      await mkdir(this.media.root, { recursive: true });
      const final = join(this.media.root, randomUUID() + '.mp4');
      temp = final + '.part.mp4';
      args.push(temp);
      await runMediaTool(resolveToolPath('ffmpeg'), args);
      const info = await probeMedia(temp);
      await rename(temp, final);
      const file = await this.media.register(final, undefined, {
        ...this.media.owner(plan),
        category: '成片',
      });
      return update({ status: 'succeeded', fileId: file.id, info });
    } catch (error) {
      update({
        status: 'failed',
        error: error instanceof Error ? error.message : '成片生成失败。',
      });
      throw error;
    } finally {
      if (temp) await unlink(temp).catch(() => {});
    }
  }
  confirm(input: { compositionId: string }) {
    const c = this.db.require<Composition>('composition', input.compositionId);
    assert(c.status === 'succeeded' && c.fileId, 'NO_OUTPUT');
    return this.db.put('composition', c.id, { ...c, confirmed: true }, c.revision).data;
  }
}
