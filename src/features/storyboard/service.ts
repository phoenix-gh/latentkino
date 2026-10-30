import { isEpisodeAsset } from '../../shared/asset-scope';
import { resolveVisualStyle } from '../../shared/visual-style';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type AssetRef,
  type AssetVersion,
  type Job,
  type MediaFile,
  type Project,
  type StageRevision,
  type Video,
} from '../../shared/domain';
import type { ProjectService } from '../projects/service';
import type { AssetService } from '../assets/service';
import type { SettingsService } from '../settings/service';
import type { LlmClient } from '../authoring/llm-client';
import { resolvePrompt } from '../prompts/prompt-resolver';
import { authoringValues, promptAssetSummary, promptShot } from '../prompts/context';
import type { BoardShot, StoryboardSource, StoryboardState, VideoAsset } from './types';
import { linkLegacySegments, syncBoardSegments } from './plan-source';
import { SHOT_MODES } from './shot-mode';

const fields = z.object({
  id: z.uuid(),
  videoId: z.string(),
  order: z.number().int().nonnegative(),
  title: z.string(),
  description: z.string(),
  motionIntent: z.string(),
  seconds: z.number().positive().max(600),
  referenceVersionIds: z.array(z.string()),
  assetNames: z.array(z.string()).optional(),
  imagePrompt: z.object({ zh: z.string(), en: z.string() }),
  generationMode: z.enum(SHOT_MODES).optional(),
  active: z.boolean(),
});
type ShotInput = { videoId: string; shotId: string; expectedRevision: number };
type ImageJobs = {
  generateAsset(input: {
    assetId: string;
    references: AssetRef[];
    videoId: string;
    parameters?: Record<string, unknown>;
  }): Job;
};

/** Titles and ordering do not change the visual source identity. */
export function storyboardSignature(shot: BoardShot, video: Video): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        description: shot.description,
        motionIntent: shot.motionIntent,
        seconds: shot.seconds,
        imagePrompt: shot.imagePrompt,
        references: shot.referenceVersionIds,
        assetNames: shot.assetNames ?? [],
        spec: video.spec,
      }),
    )
    .digest('hex');
}

export function storyboardImageNeedsReview(shot: BoardShot, video: Video): boolean {
  return (
    !!shot.adoptedVersionId && shot.adoptedSourceSignature !== storyboardSignature(shot, video)
  );
}

export class StoryboardService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private assets: AssetService,
    private settings: SettingsService,
    private llm: LlmClient,
    private jobs: ImageJobs,
  ) {}

  private video(videoId: string, expectedRevision?: number): Video {
    const video = this.db.require<Video>('video', videoId);
    assert(!video.deletedAt, 'NOT_FOUND');
    assert((video.productionMode ?? 'storyboard') === 'storyboard', 'INVALID_PRODUCTION_MODE');
    if (expectedRevision !== undefined)
      assert(video.revision === expectedRevision, 'REVISION_CONFLICT', '视频已修改，请重新载入。');
    return video;
  }
  private shot(videoId: string, shotId: string): BoardShot {
    const shot = this.db.require<BoardShot>('board_shot', shotId);
    assert(shot.videoId === videoId, 'VIDEO_MISMATCH');
    assert(shot.active, 'SHOT_ARCHIVED');
    return shot;
  }
  private namedAsset(video: Video, name: string, includeDeleted = false): VideoAsset | undefined {
    const matches = this.db
      .list<VideoAsset>('asset', video.projectId)
      .filter(
        (a) =>
          (includeDeleted || !a.deletedAt) &&
          isEpisodeAsset(a, video.id) &&
          ['character', 'scene', 'prop'].includes(a.type) &&
          a.name === name,
      );
    return matches.length === 1 ? matches[0] : undefined;
  }
  private namedVersion(video: Video, name: string): string | undefined {
    const candidate = this.namedAsset(video, name),
      asset = candidate?.deletedAt ? undefined : candidate,
      id = asset?.adoptedVersionId ?? asset?.sourceAssetVersionId;
    if (!asset || !id) return;
    const version = this.db.get<AssetVersion>('asset_version', id)?.data;
    if (
      !version ||
      version.projectId !== video.projectId ||
      !(version.assetId === asset.id || id === asset.sourceAssetVersionId)
    )
      return;
    const source = this.db.get<VideoAsset>('asset', version.assetId)?.data;
    if (
      !source ||
      source.projectId !== video.projectId ||
      (source.videoId && source.videoId !== video.id)
    )
      return;
    try {
      this.image(version.fileId);
      return id;
    } catch {
      return;
    }
  }
  private missingNames(shot: BoardShot, video: Video): string[] {
    return (shot.assetNames ?? []).filter((name) => {
      const assets = this.db
        .list<VideoAsset>('asset', video.projectId)
        .filter((a) => isEpisodeAsset(a, video.id) && a.name === name);
      // Keep explicitly selected historical versions when the asset adopts a newer one.
      return !shot.referenceVersionIds.some((id) => {
        const version = this.db.get<AssetVersion>('asset_version', id)?.data;
        if (!version || version.projectId !== video.projectId) return false;
        const source = this.db.get<VideoAsset>('asset', version.assetId)?.data;
        if (
          !source ||
          source.projectId !== video.projectId ||
          (source.videoId && source.videoId !== video.id)
        )
          return false;
        // Explicit version selection establishes identity even for shared assets;
        // automatic name resolution remains limited to unique episode assets.
        const direct = source.name === name && ['character', 'scene', 'prop'].includes(source.type);
        const scoped = assets.some(
          (asset) => version.assetId === asset.id || id === asset.sourceAssetVersionId,
        );
        if (!direct && !scoped) return false;
        try {
          this.image(version.fileId);
          return true;
        } catch {
          return false;
        }
      });
    });
  }
  get({ videoId }: { videoId: string }): StoryboardState {
    const video = this.video(videoId);
    linkLegacySegments(this.db, videoId);
    this.db.transaction(() => {
      const existing = this.db.list<BoardShot>('board_shot', videoId);
      const latest = this.db
        .list<StageRevision>('stage', videoId)
        .filter((s) => s.stage === 'storyboard')
        .at(-1);
      const marker = this.db.get<{ stageId?: string }>(
        'board_migration',
        `board-migration:${videoId}`,
      );
      if (marker && marker.data.stageId === latest?.id) return;
      if (Array.isArray(latest?.content)) {
        const retained = new Set<string>();
        for (const [order, raw] of latest.content.entries()) {
          if (!raw || typeof raw !== 'object') continue;
          // Never infer a relationship to legacy generation shots by row or name.
          const shot = {
            videoId,
            order,
            title: typeof raw.title === 'string' ? raw.title : `镜头 ${order + 1}`,
            description: typeof raw.description === 'string' ? raw.description : '',
            motionIntent: typeof raw.motionIntent === 'string' ? raw.motionIntent : '',
            seconds:
              typeof raw.seconds === 'number' && Number.isFinite(raw.seconds) && raw.seconds > 0
                ? raw.seconds
                : 5,
            referenceVersionIds: [],
            imagePrompt: { zh: '', en: '' },
            active: true,
          };
          const candidates = existing.filter(
            (s) => s.active && s.title === shot.title && s.description === shot.description,
          );
          const duplicates = latest.content.filter(
            (r) => r && r.title === shot.title && r.description === shot.description,
          );
          const explicit =
            typeof raw.id === 'string' ? existing.find((s) => s.id === raw.id) : undefined;
          const match =
            explicit ??
            (candidates.length === 1 && duplicates.length === 1 ? candidates[0] : undefined);
          const old = match && !retained.has(match.id) ? match : undefined;
          const id = old?.id ?? randomUUID();
          retained.add(id);
          const assetNames = Array.isArray(raw.assetNames)
            ? [
                ...new Set<string>(
                  raw.assetNames.filter(
                    (n: unknown): n is string => typeof n === 'string' && !!n.trim(),
                  ),
                ),
              ]
            : undefined;
          // Explicit IDs (including an empty list) are authoritative. Replanning must
          // never replace pinned versions merely because an asset adopted a new image.
          const explicitRefs = z.array(z.string()).safeParse(raw.referenceVersionIds);
          const refs = explicitRefs.success
            ? [...explicitRefs.data]
            : [...(old?.referenceVersionIds ?? [])];
          if (!explicitRefs.success)
            for (const name of assetNames ?? []) {
              if (old?.assetNames?.includes(name)) continue;
              const asset = this.namedAsset(video, name);
              const bound =
                asset &&
                refs.some((id) => {
                  const version = this.db.get<AssetVersion>('asset_version', id)?.data;
                  return version?.assetId === asset.id || id === asset.sourceAssetVersionId;
                });
              if (bound) continue;
              const version = this.namedVersion(video, name);
              if (version && !refs.includes(version)) refs.push(version);
            }
          this.db.put(
            'board_shot',
            id,
            {
              ...shot,
              ...(old
                ? {
                    ...old,
                    order,
                    title: shot.title,
                    description: shot.description,
                    motionIntent: shot.motionIntent,
                    seconds: shot.seconds,
                    active: true,
                  }
                : {}),
              ...(assetNames ? { assetNames } : {}),
              referenceVersionIds: refs,
            },
            id === old?.id ? old.revision : 0,
            videoId,
          );
        }
        for (const old of existing)
          if (old.active && !retained.has(old.id))
            this.db.put('board_shot', old.id, { ...old, active: false }, old.revision);
      }
      // An empty board is a completed migration too: removed shots must not return.
      this.db.put(
        'board_migration',
        `board-migration:${videoId}`,
        { videoId, stageId: latest?.id },
        marker?.revision ?? 0,
        videoId,
      );
    });
    syncBoardSegments(this.db, videoId);
    return {
      shots: this.db
        .list<BoardShot>('board_shot', videoId)
        .filter((s) => s.active)
        .sort((a, b) => a.order - b.order)
        .map((s) => ({
          ...s,
          missingAssetNames: this.missingNames(s, video),
          imageNeedsReview: storyboardImageNeedsReview(s, video),
        })),
      assets: this.db
        .list<VideoAsset>('asset', video.projectId)
        .filter((a) => !a.videoId || a.videoId === videoId),
    };
  }
  private touch(video: Video): void {
    syncBoardSegments(this.db, video.id);
    const stageStates = this.projects.invalidate(video.stageStates, 'storyboard');
    stageStates.storyboard = 'pending_confirmation';
    this.db.put('video', video.id, { ...video, stageStates }, video.revision);
  }
  private snapshot(videoId: string): void {
    const shots = this.db
      .list<BoardShot>('board_shot', videoId)
      .filter((s) => s.active)
      .sort((a, b) => a.order - b.order);
    const stage = this.db.put(
      'stage',
      randomUUID(),
      {
        videoId,
        stage: 'storyboard',
        content: shots,
        status: 'pending_confirmation',
        dependencyIds: [],
      },
      0,
      videoId,
    );
    this.db.put('board_migration', `board-migration:${videoId}`, { videoId, stageId: stage.id });
  }
  save(input: { videoId: string; shots: BoardShot[]; expectedRevision: number }): StoryboardState {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision);
      this.get(input);
      assert(new Set(input.shots.map((s) => s.id)).size === input.shots.length, 'DUPLICATE_SHOT');
      for (const [order, raw] of input.shots.entries()) {
        const value = fields.parse(raw);
        assert(value.videoId === video.id, 'VIDEO_MISMATCH');
        const old = this.db.get<BoardShot>('board_shot', value.id)?.data;
        if (old) assert(old.videoId === video.id, 'VIDEO_MISMATCH');
        // Image ownership and adoption are only changed by dedicated operations.
        assert(
          raw.imageAssetId === old?.imageAssetId && raw.adoptedVersionId === old?.adoptedVersionId,
          'IMAGE_OPERATION_REQUIRED',
        );
        assert(
          !value.referenceVersionIds.some((id) => this.isOwnImageVersion(old, id)),
          'INVALID_REFERENCE',
          '分镜图不能作为本镜头自己的参考素材。',
        );
        // 其他分镜段未改变时保留其版本，避免打断正在进行的单段操作。
        if (old && JSON.stringify(fields.parse(old)) === JSON.stringify({ ...value, order }))
          continue;
        this.db.put(
          'board_shot',
          value.id,
          { ...old, ...value, order },
          old?.revision ?? 0,
          video.id,
        );
      }
      const ids = new Set(input.shots.map((s) => s.id));
      for (const old of this.db.list<BoardShot>('board_shot', video.id))
        if (old.active && !ids.has(old.id))
          this.db.put('board_shot', old.id, { ...old, active: false }, old.revision);
      this.snapshot(video.id);
      this.touch(video);
      return this.get(input);
    });
  }
  private image(fileId: string): void {
    const file = this.db.require<MediaFile>('file', fileId);
    assert(file.mime.startsWith('image/'), 'INVALID_MEDIA', '请选择图片版本。');
    const path = this.assets.media.resolve(fileId);
    accessSync(path, constants.R_OK);
    assert(statSync(path).isFile() && statSync(path).size > 0, 'INVALID_MEDIA');
  }
  /** 分镜图的任何版本（含历史生成图、接用的尾帧）都属于镜头自身，不能再作为它的参考素材。 */
  private isOwnImageVersion(shot: BoardShot | undefined, versionId: string): boolean {
    if (!shot?.imageAssetId) return false;
    const version = this.db.get<AssetVersion>('asset_version', versionId)?.data;
    return version?.assetId === shot.imageAssetId;
  }
  /** 实际提交的参考版本；旧数据中误存的自身分镜图在这里排除，图片编号按剩余顺序计算。 */
  private submittedReferenceIds(shot: BoardShot): string[] {
    return shot.referenceVersionIds.filter((id) => !this.isOwnImageVersion(shot, id));
  }
  private references(shot: BoardShot, video: Video): AssetRef[] {
    return this.submittedReferenceIds(shot).map((id, slot) => {
      const version = this.db.require<AssetVersion>('asset_version', id),
        asset = this.db.require<VideoAsset>('asset', version.assetId);
      assert(
        version.projectId === video.projectId && asset.projectId === video.projectId,
        'PROJECT_MISMATCH',
      );
      assert(!asset.videoId || asset.videoId === video.id, 'VIDEO_MISMATCH');
      this.image(version.fileId);
      return { assetVersionId: id, role: asset.type, slot };
    });
  }
  imageAsset(input: { videoId: string; shotId: string; expectedRevision?: number }): VideoAsset {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId);
      const old = shot.imageAssetId
        ? this.db.require<VideoAsset>('asset', shot.imageAssetId)
        : undefined;
      if (old)
        assert(
          old.projectId === video.projectId && old.videoId === video.id && old.type === 'frame',
          'INVALID_IMAGE_ASSET',
        );
      const value = {
        projectId: video.projectId,
        videoId: video.id,
        type: 'frame' as const,
        name: shot.title,
        description: shot.description,
        prompt: shot.imagePrompt.en.trim() || shot.imagePrompt.zh.trim(),
      };
      const asset = this.db.put(
        'asset',
        old?.id ?? randomUUID(),
        { ...old, ...value },
        old?.revision ?? 0,
        video.projectId,
      ).data;
      if (!old) {
        this.db.put('board_shot', shot.id, { ...shot, imageAssetId: asset.id }, shot.revision);
        this.touch(video);
      }
      return asset;
    });
  }
  generateImage(input: ShotInput): Job {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId);
      assert(shot.description.trim(), 'EMPTY_DESCRIPTION');
      assert(shot.imagePrompt.zh.trim() || shot.imagePrompt.en.trim(), 'EMPTY_PROMPT');
      assert(
        !this.missingNames(shot, video).length,
        'MISSING_INPUT',
        '分镜引用的素材图片尚未就绪，请补充或明确移除缺失引用。',
      );
      const references = this.references(shot, video),
        asset = this.imageAsset(input);
      const job = this.jobs.generateAsset({
        assetId: asset.id,
        references,
        videoId: video.id,
        parameters: { boardSignature: storyboardSignature(shot, video), boardShotId: shot.id },
      });
      const storyboardSource: StoryboardSource = {
        videoId: video.id,
        shotId: shot.id,
        signature: storyboardSignature(shot, video),
        imagePrompt: structuredClone(shot.imagePrompt),
        referenceVersionIds: [...shot.referenceVersionIds],
        videoSpec: structuredClone(video.spec),
      };
      return this.db.put(
        'job',
        job.id,
        { ...job, snapshot: { ...job.snapshot, storyboardSource } },
        job.revision,
      ).data;
    });
  }
  promptContext(input: Pick<ShotInput, 'videoId' | 'shotId'> & { expectedRevision?: number }) {
    const video = this.video(input.videoId, input.expectedRevision);
    const shot = this.shot(video.id, input.shotId);
    const workspace = this.projects.workspace(video.id);
    assert(shot.description.trim(), 'EMPTY_DESCRIPTION');
    const references = this.references(shot, video)
      .sort((first, second) => first.slot - second.slot)
      .map((ref) => {
        const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
        const asset = this.db.require<VideoAsset>('asset', version.assetId);
        return promptAssetSummary(asset);
      });
    // 分镜图按参考素材顺序提交，文字中的引用转为“素材名（图n）”与图片对应。
    // 只交叙事字段：旧图片提示词、采用状态和记录编号会误导重新生成。
    const modelShot = promptShot(
      { ...shot, referenceVersionIds: this.submittedReferenceIds(shot) },
      true,
    );
    const values = {
      ...authoringValues({
        creative: video.brief,
        spec: video.spec,
        style: resolveVisualStyle(workspace.video, workspace.project),
        assets: references,
        projectName: workspace.project.name,
        videoTitle: video.title,
      }),
      segment: JSON.stringify(modelShot),
      shot_description: modelShot.description,
      reference_assets: JSON.stringify(references),
    };
    values.context_json = JSON.stringify({
      shot: modelShot,
      references,
      spec: video.spec,
      style: resolveVisualStyle(workspace.video, workspace.project),
    });
    return { video, shot, workspace, references, values };
  }

  async generatePrompt(input: ShotInput): Promise<StoryboardState> {
    const { video, shot, workspace, values } = this.promptContext(input);
    const request = resolvePrompt(this.db, {
      operation: 'storyboardImage',
      videoId: video.id,
      values,
    });
    const { provider, model } = this.settings.resolveModel(workspace.project.defaultModelRef);
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: request.template.label,
      projectId: workspace.project.id,
      videoId: video.id,
      template: request.template,
    });
    const parsed = z.object({ zh: z.string().trim().min(1), en: z.string().trim().min(1) }).parse(
      JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      ),
    );
    return this.db.transaction(() => {
      const latestVideo = this.video(video.id);
      assert(
        JSON.stringify([
          latestVideo.brief,
          latestVideo.title,
          latestVideo.spec,
          latestVideo.visualStyle,
        ]) === JSON.stringify([video.brief, video.title, video.spec, video.visualStyle]),
        'REVISION_CONFLICT',
      );
      assert(
        this.db.require<Project>('project', workspace.project.id).revision ===
          workspace.project.revision,
        'REVISION_CONFLICT',
      );
      assert(this.shot(video.id, shot.id).revision === shot.revision, 'REVISION_CONFLICT');
      this.db.put('board_shot', shot.id, { ...shot, imagePrompt: parsed }, shot.revision);
      this.snapshot(video.id);
      this.touch(latestVideo);
      return this.get(input);
    });
  }
  /**
   * 用上一分镜段已采用视频的尾帧作为本段分镜图并采用，本段随之按首帧生视频与上一段衔接。
   * 尾帧提取沿用素材服务（同一结果只提取一次）；提取期间分镜被修改时按版本号拒绝。
   */
  async useTailFrame(input: ShotInput): Promise<StoryboardState> {
    const video = this.video(input.videoId, input.expectedRevision);
    const shot = this.shot(video.id, input.shotId);
    const segments = this.projects.workspace(video.id).segments;
    const current = segments.find((segment) => segment.planSource?.boardShotId === shot.id);
    assert(current, 'PREVIOUS_SEGMENT_REQUIRED', '请先保存分镜段。');
    const previous = segments.filter((segment) => segment.order < current.order).at(-1);
    assert(
      previous?.adoptedResultId,
      'PREVIOUS_SEGMENT_REQUIRED',
      '上一分镜段还没有采用的视频，无法使用尾帧。',
    );
    const tail = await this.assets.previousTailFrame({
      videoId: video.id,
      segmentId: current.id,
      sourceResultId: previous.adoptedResultId,
    });
    const asset = this.imageAsset({ videoId: video.id, shotId: shot.id });
    const version = await this.assets.addVersion(
      asset.id,
      this.assets.media.resolve(tail.version.fileId),
    );
    return this.adopt({
      videoId: video.id,
      shotId: shot.id,
      versionId: version.id,
      expectedRevision: this.db.require<Video>('video', video.id).revision,
    });
  }
  clearAdoption(input: ShotInput): StoryboardState {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId);
      this.db.put(
        'board_shot',
        shot.id,
        { ...shot, adoptedVersionId: undefined, adoptedSourceSignature: undefined },
        shot.revision,
      );
      this.snapshot(video.id);
      this.touch(video);
      return this.get(input);
    });
  }
  adopt(input: ShotInput & { versionId: string }): StoryboardState {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId),
        version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(
        shot.imageAssetId &&
          version.assetId === shot.imageAssetId &&
          version.projectId === video.projectId,
        'INVALID_IMAGE_VERSION',
      );
      this.image(version.fileId);
      if (version.sourceJobId) {
        const job = this.db.require<Job>('job', version.sourceJobId),
          source = (job.snapshot as Job['snapshot'] & { storyboardSource?: StoryboardSource })
            .storyboardSource;
        assert(
          job.status === 'succeeded' &&
            job.assetId === shot.imageAssetId &&
            job.videoId === video.id,
          'IMAGE_JOB_NOT_SUCCEEDED',
        );
        assert(
          source?.shotId === shot.id &&
            source.videoId === video.id &&
            source.signature === storyboardSignature(shot, video) &&
            job.snapshot.parameters?.boardSignature === source.signature,
          'STALE_IMAGE_SOURCE',
          '镜头内容已变化，请重新生成图片。',
        );
      }
      this.db.put(
        'board_shot',
        shot.id,
        {
          ...shot,
          adoptedVersionId: version.id,
          adoptedSourceSignature: storyboardSignature(shot, video),
        },
        shot.revision,
      );
      this.snapshot(video.id);
      this.touch(video);
      return this.get(input);
    });
  }
}
