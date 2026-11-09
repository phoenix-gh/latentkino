import { isEpisodeAsset } from '../../shared/asset-scope';
import { linkShotMentions, plainShotText, shotTextForModel } from './shot-text';
import { resolveVisualStyle } from '../../shared/visual-style';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import { usesBoardShots } from '../../shared/production-flows';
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
import { attachVisionInputs } from '../authoring/vision-inputs';
import { resolvePrompt } from '../prompts/prompt-resolver';
import type { PromptValues } from '../prompts/template-runtime';
import { authoringValues, promptAssetSummary, promptShot } from '../prompts/context';
import type {
  BoardShot,
  ShotBeat,
  ShotKeyframe,
  StoryboardSource,
  StoryboardState,
  VideoAsset,
} from './types';
import { syncBoardSegments } from './plan-source';
import { copyBoardShot } from './shot-copy';
import type { BRollMarker } from '../b-roll/markers';
import { RETENTION_LEVELS } from '../../shared/reference-retention';
import { SHOT_MODES } from './shot-mode';
import { gridLayout, panelsFromBeats, type StoryboardPanel } from './panels';
import { beatsIssue, normalizeBeats, withTotalSeconds } from './shot-beats';
import {
  keyframeNeedsReview,
  lastFrameNeedsReview,
  storyboardImageNeedsReview,
  storyboardSignature,
} from './signatures';

export {
  keyframeNeedsReview,
  keyframeSignature,
  storyboardImageNeedsReview,
  storyboardSignature,
} from './signatures';

// 镜头关键帧与段尾帧的存储结构；提示词草稿随分镜段保存，图片与采用只能经关键帧操作改变。
const keyframeFields = z.object({
  assetId: z.string(),
  prompt: z.object({ zh: z.string(), en: z.string() }),
  adoptedVersionId: z.string().optional(),
  adoptedSignature: z.string().optional(),
  isFirstFrame: z.boolean(),
});

const fields = z.object({
  id: z.uuid(),
  videoId: z.string(),
  order: z.number().int().nonnegative(),
  title: z.string(),
  description: z.string(),
  shots: z.array(
    z.object({
      id: z.string().min(1),
      start: z.number().nonnegative(),
      end: z.number().positive(),
      text: z.string(),
      keyframe: keyframeFields.optional(),
    }),
  ),
  transition: z.string(),
  // 加入环境声之前保存的分镜段没有这个字段，按空处理。
  ambience: z.string().default(''),
  seconds: z.number().positive().max(600),
  referenceVersionIds: z.array(z.string()),
  referenceRetention: z
    .record(
      z.string(),
      z.object({ level: z.enum(RETENTION_LEVELS), note: z.string().max(500).optional() }),
    )
    .optional(),
  assetNames: z.array(z.string()).optional(),
  gridPrompt: z.object({ zh: z.string(), en: z.string() }).optional(),
  generationMode: z.enum(SHOT_MODES).optional(),
  lastFrame: keyframeFields.optional(),
  roll: z.enum(['a-roll', 'b-roll']).optional(),
  // B-roll 的插入点（原句），用户可以在编辑区修改。
  sourceLine: z.string().max(500).optional(),
  active: z.boolean(),
});

type ShotInput = { videoId: string; shotId: string; expectedRevision: number };

/** “生成 B-roll”给每条剧本标记设计出的分镜段内容。 */
export interface BRollDraft {
  marker: BRollMarker;
  title: string;
  description: string;
  shots: { start: number; end: number; text: string }[];
  seconds: number;
  ambience: string;
  assetNames: string[];
  graphic?: { template: 'card' | 'corner' | 'title'; lines: string[] };
}
type ImageJobs = {
  generateAsset(input: {
    assetId: string;
    references: AssetRef[];
    videoId: string;
    parameters?: Record<string, unknown>;
  }): Job;
};

const EMPTY_PROMPT = { zh: '', en: '' };

/** 宫格必须能从镜头列表排出合法的格，否则拒绝编写提示词与生成。 */
function gridPanels(shot: BoardShot, text: (value: string) => string): StoryboardPanel[] {
  const parsed = panelsFromBeats(
    shot.shots.map((beat) => ({ ...beat, text: text(beat.text) })),
    shot.seconds,
  );
  assert(parsed.ok, 'INVALID_PANELS', parsed.ok ? '' : parsed.reason);
  return parsed.panels;
}

/** 规划结果里的镜头：时间有误差时按顺序重排；没有任何镜头内容时退回一个空镜头，保留简述供用户重写。 */
function plannedBeats(raw: unknown, seconds: number): ShotBeat[] {
  const fallback: ShotBeat[] = [{ id: randomUUID(), start: 0, end: seconds, text: '' }];
  if (!Array.isArray(raw) || !raw.length) return fallback;
  const beats = raw.map((item) => ({
    // 分镜快照里的镜头带 id，按原 id 恢复；模型规划的新镜头没有 id。
    id: typeof item?.id === 'string' && item.id ? item.id : randomUUID(),
    start: Number(item?.start),
    end: Number(item?.end),
    text: typeof item?.text === 'string' ? item.text : '',
  }));
  if (!beatsIssue(beats, seconds)) return beats;
  if (!beats.some((beat) => beat.text.trim())) return fallback;
  // 模型的时间常有小误差（留空隙、总长差一点）：保留文字和各镜头时长，按顺序首尾相接，
  // 最后一个镜头的结束时间对齐分镜段时长，不因计时问题丢掉镜头内容。
  const tiled = beats.map((beat) => {
    const length = beat.end - beat.start;
    return { ...beat, start: 0, end: Number.isFinite(length) && length > 0 ? length : 1 };
  });
  return withTotalSeconds(normalizeBeats(tiled), seconds);
}

/** 两组镜头的时间、文字与音效完全相同。 */
function sameBeats(left: ShotBeat[], right: ShotBeat[]): boolean {
  const content = (beats: ShotBeat[]) =>
    JSON.stringify(beats.map(({ start, end, text }) => ({ start, end, text })));
  return content(left) === content(right);
}

/** 派生字段不落库：保存前去掉段尾帧的复核状态。 */
function storedKeyframe(keyframe: ShotKeyframe | undefined): ShotKeyframe | undefined {
  if (!keyframe) return undefined;
  const { needsReview: _needsReview, ...stored } = keyframe;
  return stored;
}

/** 派生字段不落库：保存前去掉关键帧的复核状态。 */
function storedBeats(beats: ShotBeat[]): ShotBeat[] {
  return beats.map(({ keyframe, ...beat }) => {
    if (!keyframe) return beat;
    const { needsReview: _needsReview, ...stored } = keyframe;
    return { ...beat, keyframe: stored };
  });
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
    assert(usesBoardShots(video), 'INVALID_PRODUCTION_MODE');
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
  /** 规划结果中可写成引用的素材：名称对应的本集素材已在参考列表中，取列表里它的那一版。 */
  private mentionLinks(video: Video, names: string[], refs: string[]) {
    return names.flatMap((name) => {
      const asset = this.namedAsset(video, name);
      const versionId =
        asset &&
        refs.find((id) => {
          const version = this.db.get<AssetVersion>('asset_version', id)?.data;
          return version?.assetId === asset.id || id === asset.sourceAssetVersionId;
        });
      return versionId ? [{ name, versionId }] : [];
    });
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
          const seconds =
            typeof raw.seconds === 'number' && Number.isFinite(raw.seconds) && raw.seconds > 0
              ? raw.seconds
              : 5;
          const shot = {
            videoId,
            order,
            title: typeof raw.title === 'string' ? raw.title : `镜头 ${order + 1}`,
            description: typeof raw.description === 'string' ? raw.description : '',
            shots: plannedBeats(raw.shots, seconds),
            transition: typeof raw.transition === 'string' ? raw.transition : '',
            ambience: typeof raw.ambience === 'string' ? raw.ambience : '',
            seconds,
            referenceVersionIds: [] as string[],
            active: true,
          };
          // 已保存的描述带有 @ 引用标签，按还原后的原文与规划结果比较。
          const candidates = existing.filter(
            (s) =>
              s.active &&
              s.title === shot.title &&
              plainShotText(s.description) === shot.description,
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
          const links = this.mentionLinks(video, assetNames ?? [], refs);
          shot.description = linkShotMentions(shot.description, links);
          shot.shots = shot.shots.map((beat) => ({
            ...beat,
            text: linkShotMentions(beat.text, links),
          }));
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
                    // 镜头内容没变时保留原镜头（含关键帧）；变了就换成新镜头列表，
                    // 原镜头上的关键帧随之移除，素材与版本保留。
                    shots: sameBeats(old.shots, shot.shots) ? old.shots : shot.shots,
                    transition: shot.transition,
                    ambience: shot.ambience,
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
        // 由 B-roll 标记生成的分镜段不在规划结果里，保持启用，并重新排到新主线之后。
        for (const old of existing)
          if (old.active && !retained.has(old.id) && !old.bRollKey)
            this.db.put('board_shot', old.id, { ...old, active: false }, old.revision);
        const bRollShots = existing
          .filter((old) => old.active && old.bRollKey)
          .sort((first, second) => first.order - second.order);
        for (const [index, old] of bRollShots.entries()) {
          const current = this.db.require<BoardShot>('board_shot', old.id);
          const order = latest.content.length + index;
          if (current.order !== order)
            this.db.put('board_shot', old.id, { ...current, order }, current.revision);
        }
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
          ambience: s.ambience ?? '',
          shots: s.shots.map((beat) =>
            beat.keyframe
              ? {
                  ...beat,
                  keyframe: { ...beat.keyframe, needsReview: keyframeNeedsReview(s, beat, video) },
                }
              : beat,
          ),
          ...(s.lastFrame
            ? { lastFrame: { ...s.lastFrame, needsReview: lastFrameNeedsReview(s, video) } }
            : {}),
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
    // 分镜阶段内容不记由标记生成的 B-roll 段：它们由“生成 B-roll”维护，不能被后续的分镜规划当作主线改写。
    const shots = this.db
      .list<BoardShot>('board_shot', videoId)
      .filter((s) => s.active && !s.bRollKey)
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
        const parsed = fields.parse({
          ...raw,
          shots: storedBeats(raw.shots ?? []),
          lastFrame: storedKeyframe(raw.lastFrame),
        });
        const value = { ...parsed, shots: normalizeBeats(parsed.shots) };
        assert(value.videoId === video.id, 'VIDEO_MISMATCH');
        const issue = beatsIssue(value.shots, value.seconds);
        assert(!issue, 'INVALID_SHOTS', issue);
        assert(
          new Set(value.shots.map((beat) => beat.id)).size === value.shots.length,
          'INVALID_SHOTS',
          '镜头编号重复。',
        );
        const old = this.db.get<BoardShot>('board_shot', value.id)?.data;
        if (old) assert(old.videoId === video.id, 'VIDEO_MISMATCH');
        // 图片素材与采用只能由专门的操作改变；保存只能改关键帧的提示词和首帧标记。
        assert(
          raw.gridAssetId === old?.gridAssetId &&
            raw.adoptedVersionId === old?.adoptedVersionId &&
            this.keyframeImagesUnchanged(value.shots, old?.shots ?? []) &&
            this.lastFrameUnchanged(raw.lastFrame, old?.lastFrame),
          'IMAGE_OPERATION_REQUIRED',
        );
        assert(
          value.generationMode !== 'FL2VA' || video.productionMode === 'free',
          'INVALID_MODE',
          '首尾帧只在自由创作中可用。',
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
  /**
   * 复制分镜段可以选的目标：同一项目里按分镜制作的视频（含本视频），附带各自现有的分镜段，
   * 供对话框选择“放在哪一段之后”。
   */
  copyTargets(input: { videoId: string }): {
    videoId: string;
    title: string;
    shots: { id: string; title: string }[];
  }[] {
    const source = this.video(input.videoId);
    return this.projects
      .listVideos(source.projectId)
      .filter((video) => usesBoardShots(video))
      .map((video) => ({
        videoId: video.id,
        title: video.title,
        shots: this.get({ videoId: video.id }).shots.map((shot) => ({
          id: shot.id,
          title: shot.title,
        })),
      }));
  }
  /**
   * 把分镜段复制到同一项目的另一个视频（或本视频），放在目标视频的第 position 位（0 为最前）。
   * 文字、参考素材和已采用的图片一起复制，生成的视频不复制；规则见 shot-copy。
   * 目标视频的分镜阶段回到待确认，视频段落随之同步出来。
   */
  copyShot(input: { videoId: string; shotId: string; targetVideoId: string; position: number }): {
    shotId: string;
    storyboard: StoryboardState;
  } {
    return this.db.transaction(() => {
      const sourceVideo = this.video(input.videoId);
      const targetVideo = this.video(input.targetVideoId);
      assert(
        sourceVideo.projectId === targetVideo.projectId,
        'PROJECT_MISMATCH',
        '只能复制到同一项目的视频。',
      );
      // 先读一次，完成两边的分镜迁移，再按最新内容复制。
      this.get({ videoId: sourceVideo.id });
      const targetShots = this.get({ videoId: targetVideo.id }).shots;
      assert(
        Number.isInteger(input.position) &&
          input.position >= 0 &&
          input.position <= targetShots.length,
        'INVALID_POSITION',
        '插入位置无效。',
      );
      const copy = copyBoardShot({
        db: this.db,
        assets: this.assets,
        source: { video: sourceVideo, shot: this.shot(sourceVideo.id, input.shotId) },
        target: { video: targetVideo },
        order: input.position,
      });
      this.commit(this.db.require<Video>('video', targetVideo.id));
      return { shotId: copy.id, storyboard: this.get({ videoId: targetVideo.id }) };
    });
  }
  /**
   * 写入“生成 B-roll”的结果：每条剧本标记一个 B-roll 分镜段，排在主线之后。
   * 按标记（bRollKey）对应已有分镜段：镜头内容不变时保留原镜头和关键帧，已生成的视频结果随段落保留；
   * markerKeys 是剧本当前的全部标记，不在其中的 B-roll 段停用；在其中但这次没有结果的保持原样。
   * 原句取标记位置读出的值；用户改过的原句（与上次自动值不同）不覆盖。
   */
  applyBRoll(input: {
    videoId: string;
    drafts: BRollDraft[];
    markerKeys: string[];
  }): StoryboardState {
    return this.db.transaction(() => {
      const video = this.video(input.videoId);
      this.get(input);
      const boardShots = this.db.list<BoardShot>('board_shot', video.id);
      const mainShots = boardShots
        .filter((shot) => shot.active && !shot.bRollKey)
        .sort((first, second) => first.order - second.order);
      const firstOrder = mainShots.length ? mainShots[mainShots.length - 1].order + 1 : 0;
      const markerOrder = new Map(input.markerKeys.map((key, index) => [key, index]));
      const kept = new Set<string>();
      for (const draft of input.drafts) {
        const key = draft.marker.key;
        // 同一标记优先对应启用中的分镜段，其次是之前停用的，重新加回时保留原视频结果。
        const matches = boardShots.filter((shot) => shot.bRollKey === key && !kept.has(shot.id));
        const old = matches.find((shot) => shot.active) ?? matches[0];
        const refs = draft.assetNames
          .map((name) => this.namedVersion(video, name))
          .filter((id): id is string => !!id);
        const links = this.mentionLinks(video, draft.assetNames, refs);
        const beats = plannedBeats(draft.shots, draft.seconds).map((beat, beatIndex) => ({
          ...beat,
          id: old?.shots[beatIndex]?.id ?? beat.id,
          text: linkShotMentions(beat.text, links),
        }));
        const autoLine = draft.marker.sourceLine;
        // 与上次自动值不同就是用户改过（包括清空表示手动放），重新生成时保留。
        const userEdited = !!old && (old.sourceLine ?? '') !== (old.sourceLineAuto ?? '');
        const sourceLine = userEdited ? old?.sourceLine : autoLine;
        const id = old?.id ?? randomUUID();
        kept.add(id);
        const value: BoardShot = {
          ...(old ?? {}),
          id,
          videoId: video.id,
          order: firstOrder + (markerOrder.get(key) ?? draft.marker.index),
          title: draft.title,
          description: draft.description,
          shots: old && sameBeats(old.shots, beats) ? old.shots : beats,
          transition: '',
          ambience: draft.ambience,
          seconds: draft.seconds,
          referenceVersionIds: refs,
          assetNames: draft.assetNames,
          roll: old?.roll ?? 'b-roll',
          bRollKey: key,
          active: true,
        } as BoardShot;
        // 可选字段为空时不写，保持记录干净。
        delete value.sourceLine;
        delete value.sourceLineAuto;
        delete value.graphic;
        if (sourceLine !== undefined && (sourceLine || userEdited)) value.sourceLine = sourceLine;
        if (autoLine) value.sourceLineAuto = autoLine;
        if (draft.graphic) value.graphic = draft.graphic;
        this.db.put('board_shot', id, value, old?.revision ?? 0, video.id);
      }
      // 剧本里删掉的标记，对应的 B-roll 段停用；还在但这次没生成的，只跟着标记顺序重排。
      for (const shot of boardShots) {
        if (!shot.active || !shot.bRollKey || kept.has(shot.id)) continue;
        const current = this.db.require<BoardShot>('board_shot', shot.id);
        const position = markerOrder.get(shot.bRollKey);
        const next =
          position === undefined
            ? { ...current, active: false }
            : { ...current, order: firstOrder + position };
        this.db.put('board_shot', shot.id, next, current.revision);
      }
      this.touch(this.db.require<Video>('video', video.id));
      return this.get(input);
    });
  }

  /** 段尾帧同关键帧：只能经关键帧操作改变；保存时带上的尾帧必须与库里一致（不带表示沿用）。 */
  private lastFrameUnchanged(next: BoardShot['lastFrame'], previous: BoardShot['lastFrame']) {
    if (!next) return true;
    return (
      !!previous &&
      previous.assetId === next.assetId &&
      previous.adoptedVersionId === next.adoptedVersionId &&
      previous.adoptedSignature === next.adoptedSignature
    );
  }
  /** 关键帧的素材、采用版本与签名不能由保存改动；镜头可以删除、调整顺序，也可以移除关键帧。 */
  private keyframeImagesUnchanged(next: ShotBeat[], previous: ShotBeat[]): boolean {
    return next.every((beat) => {
      if (!beat.keyframe) return true;
      const before = previous.find((item) => item.id === beat.id)?.keyframe;
      return (
        !!before &&
        before.assetId === beat.keyframe.assetId &&
        before.adoptedVersionId === beat.keyframe.adoptedVersionId &&
        before.adoptedSignature === beat.keyframe.adoptedSignature
      );
    });
  }
  private image(fileId: string): void {
    const file = this.db.require<MediaFile>('file', fileId);
    assert(file.mime.startsWith('image/'), 'INVALID_MEDIA', '请选择图片版本。');
    const path = this.assets.media.resolve(fileId);
    accessSync(path, constants.R_OK);
    assert(statSync(path).isFile() && statSync(path).size > 0, 'INVALID_MEDIA');
  }
  /** 宫格与关键帧的任何版本都属于分镜段自身，不能再作为它的参考素材。 */
  private isOwnImageVersion(shot: BoardShot | undefined, versionId: string): boolean {
    if (!shot) return false;
    const version = this.db.get<AssetVersion>('asset_version', versionId)?.data;
    if (!version) return false;
    const ownAssets = [
      shot.gridAssetId,
      shot.lastFrame?.assetId,
      ...shot.shots.map((beat) => beat.keyframe?.assetId),
    ];
    return ownAssets.includes(version.assetId);
  }
  /** 实际提交的参考版本；误存的自身图片在这里排除，图片编号按剩余顺序计算。 */
  submittedReferenceIds(shot: BoardShot): string[] {
    return shot.referenceVersionIds.filter((id) => !this.isOwnImageVersion(shot, id));
  }
  references(shot: BoardShot, video: Video): AssetRef[] {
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
  /** 写入分镜段后的公共收尾：记录分镜快照、同步视频段落并标记分镜阶段待确认。 */
  commit(video: Video): void {
    this.snapshot(video.id);
    this.touch(video);
  }
  /** 只读校验：图片文件可读且非空。关键帧服务导入版本时复用。 */
  assertImage(fileId: string): void {
    this.image(fileId);
  }
  /** 本集当前可用的分镜段，供关键帧服务定位。 */
  requireShot(videoId: string, shotId: string, expectedRevision?: number) {
    const video = this.video(videoId, expectedRevision);
    return { video, shot: this.shot(video.id, shotId) };
  }
  /** 分镜引用的素材是否都有可用图片；生成图片前必须满足。 */
  assertReferencesReady(shot: BoardShot, video: Video): void {
    assert(
      !this.missingNames(shot, video).length,
      'MISSING_INPUT',
      '分镜引用的素材图片尚未就绪，请补充或明确移除缺失引用。',
    );
  }
  /** 宫格故事板的 frame 素材；没有时创建并挂到分镜段上。 */
  imageAsset(input: { videoId: string; shotId: string; expectedRevision?: number }): VideoAsset {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId);
      const old = shot.gridAssetId
        ? this.db.require<VideoAsset>('asset', shot.gridAssetId)
        : undefined;
      if (old)
        assert(
          old.projectId === video.projectId && old.videoId === video.id && old.type === 'frame',
          'INVALID_IMAGE_ASSET',
        );
      const prompt = shot.gridPrompt ?? EMPTY_PROMPT;
      const value = {
        projectId: video.projectId,
        videoId: video.id,
        type: 'frame' as const,
        name: `${shot.title} · 宫格`,
        description: shot.description,
        prompt: prompt.en.trim() || prompt.zh.trim(),
      };
      const asset = this.db.put(
        'asset',
        old?.id ?? randomUUID(),
        { ...old, ...value },
        old?.revision ?? 0,
        video.projectId,
      ).data;
      if (!old) {
        this.db.put('board_shot', shot.id, { ...shot, gridAssetId: asset.id }, shot.revision);
        this.touch(video);
      }
      return asset;
    });
  }
  generateImage(input: ShotInput): Job {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId);
      const prompt = shot.gridPrompt ?? EMPTY_PROMPT;
      assert(prompt.zh.trim() || prompt.en.trim(), 'EMPTY_PROMPT');
      gridPanels(shot, (value) => value);
      this.assertReferencesReady(shot, video);
      const references = this.references(shot, video),
        asset = this.imageAsset(input);
      const signature = storyboardSignature(shot, video);
      return this.queueImage({
        video,
        shot,
        assetId: asset.id,
        references,
        signature,
        prompt,
        parameters: { boardSignature: signature, boardShotId: shot.id, boardImageKind: 'grid' },
      });
    });
  }
  /** 提交图片任务，并在任务快照里记录生成时的来源，采用时据此判断内容是否已变。 */
  queueImage(input: {
    video: Video;
    shot: BoardShot;
    assetId: string;
    references: AssetRef[];
    signature: string;
    prompt: { zh: string; en: string };
    parameters: Record<string, unknown>;
    beatId?: string;
  }): Job {
    const job = this.jobs.generateAsset({
      assetId: input.assetId,
      references: input.references,
      videoId: input.video.id,
      parameters: input.parameters,
    });
    const storyboardSource: StoryboardSource = {
      videoId: input.video.id,
      shotId: input.shot.id,
      ...(input.beatId ? { beatId: input.beatId } : {}),
      signature: input.signature,
      prompt: structuredClone(input.prompt),
      referenceVersionIds: [...input.shot.referenceVersionIds],
      videoSpec: structuredClone(input.video.spec),
    };
    return this.db.put(
      'job',
      job.id,
      { ...job, snapshot: { ...job.snapshot, storyboardSource } },
      job.revision,
    ).data;
  }
  /** 分镜图提示词的公共上下文：参考素材摘要、模板变量与画面风格。宫格和关键帧共用。 */
  baseContext(video: Video, shot: BoardShot) {
    const workspace = this.projects.workspace(video.id);
    const references = this.references(shot, video)
      .sort((first, second) => first.slot - second.slot)
      .map((ref) => {
        const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
        const asset = this.db.require<VideoAsset>('asset', version.assetId);
        return promptAssetSummary(asset);
      });
    const style = resolveVisualStyle(workspace.video, workspace.project);
    const values: PromptValues = {
      ...authoringValues({
        creative: video.brief,
        spec: video.spec,
        style,
        assets: references,
        projectName: workspace.project.name,
        videoTitle: video.title,
      }),
      reference_assets: JSON.stringify(references),
    };
    return { workspace, references, values, style };
  }
  promptContext(input: Pick<ShotInput, 'videoId' | 'shotId'> & { expectedRevision?: number }) {
    const video = this.video(input.videoId, input.expectedRevision);
    const shot = this.shot(video.id, input.shotId);
    const { workspace, references, values, style } = this.baseContext(video, shot);
    const referenceIds = this.submittedReferenceIds(shot);
    // 宫格按参考素材顺序提交，文字中的引用转为“素材名（图n）”与图片对应；音效不画进素描。
    const modelShot = promptShot({ ...shot, referenceVersionIds: referenceIds }, true);
    const panels = gridPanels(shot, (value) => shotTextForModel(value, referenceIds, true));
    const layout = gridLayout(panels.length);
    const grid = { ...layout, panels };
    values.segment = JSON.stringify(modelShot);
    values.shot_description = modelShot.description;
    values.context_json = JSON.stringify({
      shot: modelShot,
      references,
      spec: video.spec,
      style,
      grid,
    });
    values.storyboard_grid = JSON.stringify(grid);
    values.grid_rows = layout.rows;
    values.grid_cols = layout.cols;
    values.panel_count = panels.length;
    return { video, shot, workspace, references, values };
  }

  /**
   * 按简述重写出的镜头：时间按本段时长规整（与分镜规划同一套规则），文字里的素材名转成 @ 引用。
   * 镜头全部换成新 id，旧镜头上的关键帧不再对应，和手动删掉镜头一样。
   */
  rewrittenBeats(video: Video, shot: BoardShot, raw: unknown): ShotBeat[] {
    const links = this.mentionLinks(video, shot.assetNames ?? [], shot.referenceVersionIds);
    return plannedBeats(raw, shot.seconds).map((beat) => ({
      ...beat,
      id: randomUUID(),
      text: linkShotMentions(beat.text, links),
    }));
  }

  /** 分镜段参考素材的名称，按提交顺序；还没选参考素材时用规划时点名的素材。 */
  referenceNames(shot: BoardShot): string[] {
    const names = this.submittedReferenceIds(shot).map((id) => {
      const version = this.db.require<AssetVersion>('asset_version', id);
      return this.db.require<VideoAsset>('asset', version.assetId).name;
    });
    return names.length ? names : (shot.assetNames ?? []);
  }

  /** 让文字模型编写图片提示词：参考图按“图n”顺序附上，返回中英文两版。 */
  async writeImagePrompt(input: {
    operation: 'storyboardGrid' | 'storyboardImage';
    video: Video;
    shot: BoardShot;
    workspace: ReturnType<StoryboardService['baseContext']>['workspace'];
    values: PromptValues;
  }): Promise<{ zh: string; en: string }> {
    const request = resolvePrompt(this.db, {
      operation: input.operation,
      videoId: input.video.id,
      values: input.values,
    });
    const referenceFiles = this.submittedReferenceIds(input.shot).map(
      (id) => this.db.require<AssetVersion>('asset_version', id).fileId,
    );
    // 没有参考图时不经过异步附图，请求与原来完全一致。
    const messages = referenceFiles.length
      ? await attachVisionInputs(request.messages, referenceFiles, this.db, this.assets.media)
      : request.messages;
    const { provider, model } = this.settings.resolveModel(input.workspace.project.defaultModelRef);
    const text = await this.llm.generate(provider, model, messages, {
      stage: request.template.label,
      projectId: input.workspace.project.id,
      videoId: input.video.id,
      template: request.template,
    });
    return z.object({ zh: z.string().trim().min(1), en: z.string().trim().min(1) }).parse(
      JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      ),
    );
  }

  /** 等待模型期间视频设定、项目或分镜段被改动时，结果不写回。 */
  assertUnchangedSince(video: Video, shot: BoardShot, projectRevision: number): Video {
    const latestVideo = this.video(video.id);
    const settings = (item: Video) => [item.brief, item.title, item.spec, item.visualStyle];
    assert(
      JSON.stringify(settings(latestVideo)) === JSON.stringify(settings(video)),
      'REVISION_CONFLICT',
    );
    assert(
      this.db.require<Project>('project', video.projectId).revision === projectRevision,
      'REVISION_CONFLICT',
    );
    assert(this.shot(video.id, shot.id).revision === shot.revision, 'REVISION_CONFLICT');
    return latestVideo;
  }

  async generatePrompt(input: ShotInput): Promise<StoryboardState> {
    const { video, shot, workspace, values } = this.promptContext(input);
    const parsed = await this.writeImagePrompt({
      operation: 'storyboardGrid',
      video,
      shot,
      workspace,
      values,
    });
    return this.db.transaction(() => {
      const latestVideo = this.assertUnchangedSince(video, shot, workspace.project.revision);
      this.db.put('board_shot', shot.id, { ...shot, gridPrompt: parsed }, shot.revision);
      this.commit(latestVideo);
      return this.get(input);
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
      this.commit(video);
      return this.get(input);
    });
  }
  adopt(input: ShotInput & { versionId: string }): StoryboardState {
    return this.db.transaction(() => {
      const video = this.video(input.videoId, input.expectedRevision),
        shot = this.shot(video.id, input.shotId),
        version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(
        !!shot.gridAssetId &&
          version.assetId === shot.gridAssetId &&
          version.projectId === video.projectId,
        'INVALID_IMAGE_VERSION',
      );
      this.image(version.fileId);
      const signature = storyboardSignature(shot, video);
      if (version.sourceJobId) this.assertJobSource(version, shot, video, signature);
      this.db.put(
        'board_shot',
        shot.id,
        { ...shot, adoptedVersionId: version.id, adoptedSourceSignature: signature },
        shot.revision,
      );
      this.commit(video);
      return this.get(input);
    });
  }
  /** 生成出来的版本只有在任务成功、且生成时的内容与当前一致时才能采用；导入的版本没有任务。 */
  assertJobSource(
    version: AssetVersion,
    shot: BoardShot,
    video: Video,
    signature: string,
    beatId?: string,
  ): void {
    const job = this.db.require<Job>('job', version.sourceJobId!),
      source = (job.snapshot as Job['snapshot'] & { storyboardSource?: StoryboardSource })
        .storyboardSource;
    assert(
      job.status === 'succeeded' && job.assetId === version.assetId && job.videoId === video.id,
      'IMAGE_JOB_NOT_SUCCEEDED',
    );
    assert(
      source?.shotId === shot.id &&
        source.videoId === video.id &&
        source.beatId === beatId &&
        source.signature === signature &&
        job.snapshot.parameters?.boardSignature === source.signature,
      'STALE_IMAGE_SOURCE',
      '镜头内容已变化，请重新生成图片。',
    );
  }
}
