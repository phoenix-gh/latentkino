/**
 * 分镜段与视频段落的对应关系。
 *
 * 分镜段是唯一的可编辑来源，视频段落由它按段增量同步（见 ADR-0002）：
 * 内容未变的段落保留提示词和采用结果；内容变化时原地更新同一段落记录，保留生成历史。
 * 段落记录的签名只含影响视频的内容及解析后的生成方式，调整顺序或改名不使视频失效。
 * v3 起分镜段由本段简述和镜头列表组成（ADR-0006），旧版本的段落已在迁移时清理。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { usesBoardShots } from '../../shared/production-flows';
import {
  assert,
  type Asset,
  type AssetRef,
  type AssetVersion,
  type Project,
  type Segment,
  type Shot,
  type StageRevision,
  type Video,
  type Workflow,
} from '../../shared/domain';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import type { BoardShot } from './types';
import {
  adoptedKeyframes,
  adoptsGrid,
  resolveShotMode,
  workflowSupportsReference,
  type ShotMode,
} from './shot-mode';
import { keyframeNeedsReview } from './signatures';
import { shotTextForModel } from './shot-text';

export const BOARD_SIGNATURE_VERSION = 3;

/** 只包含会改变视频内容的字段；标题、顺序、关键帧提示词草稿和衔接说明不在其中。 */
export function boardSegmentSignature(shot: BoardShot, video: Video, mode: ShotMode) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        description: shot.description,
        shots: shot.shots.map((beat) => ({
          id: beat.id,
          start: beat.start,
          end: beat.end,
          text: beat.text,
          keyframe: beat.keyframe?.adoptedVersionId,
          firstFrame: beat.keyframe?.isFirstFrame ?? false,
        })),
        // 空环境声和旧记录里缺少的字段一样，不让旧段落因升级而失效。
        ambience: shot.ambience || undefined,
        seconds: shot.seconds,
        references: shot.referenceVersionIds,
        // 参考方式只影响参考生视频；没有设置时不写入，旧段落不因升级而失效。
        retention:
          mode === 'Reference' && Object.keys(shot.referenceRetention ?? {}).length
            ? shot.referenceRetention
            : undefined,
        storyboard: mode === 'Reference' && adoptsGrid(shot) ? shot.adoptedVersionId : undefined,
        // 尾帧只在首尾帧方式提交；其他方式不写入，切换方式后签名与旧段落一致。
        lastFrame: mode === 'FL2VA' ? shot.lastFrame?.adoptedVersionId : undefined,
        mode,
        spec: video.spec,
      }),
    )
    .digest('hex');
}

/** 自动判断生成方式依赖当前视频工作流是否支持参考生成。 */
export function boardSupportsReference(db: StudioDb, video: Video) {
  const project = db.require<Project>('project', video.projectId);
  const workflowId = resolveStoredVideoSettings(
    db,
    video,
    project,
    undefined,
    'Reference',
  ).workflowId;
  const workflow = workflowId ? db.get<Workflow>('workflow', workflowId)?.data : undefined;
  return workflowSupportsReference(workflow);
}

function segmentMatchesShot(
  segment: Segment,
  shot: BoardShot,
  video: Video,
  supportsReference: boolean,
) {
  const source = segment.planSource;
  return (
    !!source?.boardSignature &&
    source.boardSignatureVersion === BOARD_SIGNATURE_VERSION &&
    source.boardSignature ===
      boardSegmentSignature(shot, video, resolveShotMode(shot, supportsReference))
  );
}

/**
 * 分镜段在视频段落中的引用：
 * - 首帧生视频只提交 Shot 1 的首帧；
 * - 参考生视频依次为参考素材、各镜头已采用的关键帧（按镜头顺序，带所属镜头）、宫格故事板，
 *   文字中的“图n”编号只对应参考素材，因此关键帧和宫格排在后面不影响编号。
 */
function boardSegmentReferences(db: StudioDb, shot: BoardShot, mode: ShotMode): AssetRef[] {
  const references = shot.referenceVersionIds.flatMap((versionId) => {
    const version = db.get<AssetVersion>('asset_version', versionId)?.data;
    const asset = version ? db.get<Asset>('asset', version.assetId)?.data : undefined;
    return version ? [{ assetVersionId: versionId, role: asset?.type ?? 'character' }] : [];
  });
  const keyframes = adoptedKeyframes(shot).map((keyframe) => ({
    assetVersionId: keyframe.versionId,
    role: keyframe.isFirstFrame ? 'first_frame' : 'keyframe',
    shotIndex: keyframe.beatIndex,
  }));
  const firstFrame = keyframes.filter((keyframe) => keyframe.role === 'first_frame');
  const lastFrame = shot.lastFrame?.adoptedVersionId
    ? [{ assetVersionId: shot.lastFrame.adoptedVersionId, role: 'last_frame' }]
    : [];
  const ordered: Omit<AssetRef, 'slot'>[] =
    mode === 'I2VA'
      ? firstFrame
      : mode === 'FL2VA'
        ? [...firstFrame, ...lastFrame]
        : mode === 'Reference'
          ? [
              ...references,
              ...keyframes,
              ...(adoptsGrid(shot)
                ? [{ assetVersionId: shot.adoptedVersionId!, role: 'storyboard' }]
                : []),
            ]
          : references;
  return ordered.map((reference, slot) => ({ ...reference, slot }));
}

/** 视频段落从分镜段派生的内容；@ 引用按生成方式转为模型可读文字。 */
function boardSegmentContent(db: StudioDb, shot: BoardShot, mode: ShotMode) {
  return {
    title: shot.title,
    description: shotTextForModel(shot.description, shot.referenceVersionIds, mode === 'Reference'),
    plannedSeconds: shot.seconds,
    generationMode: mode,
    references: boardSegmentReferences(db, shot, mode),
  };
}

/** 分镜段对应的制作镜头记录，供段落提示词读取动作说明。 */
function ensureProductionShot(
  db: StudioDb,
  video: Video,
  shot: BoardShot,
  order: number,
  mode: ShotMode,
) {
  const id = `production:${shot.id}`;
  const value = {
    videoId: video.id,
    order,
    description: shotTextForModel(shot.description, shot.referenceVersionIds, mode === 'Reference'),
  };
  const old = db.get<Shot>('shot', id)?.data;
  if (!old) return db.put('shot', id, value, 0, video.id).data;
  if (JSON.stringify({ ...old, ...value }) !== JSON.stringify(old))
    return db.put('shot', id, { ...old, ...value }, old.revision).data;
  return old;
}

/**
 * 按分镜段增量同步视频段落。只在内容或顺序确有变化时写入，可在每次读取分镜时调用。
 */
export function syncBoardSegments(db: StudioDb, videoId: string): void {
  db.transaction(() => {
    const video = db.require<Video>('video', videoId);
    if (!usesBoardShots(video)) return;
    const supportsReference = boardSupportsReference(db, video);
    const shots = db
      .list<BoardShot>('board_shot', videoId)
      .filter((shot) => shot.active)
      .sort((left, right) => left.order - right.order);
    const segments = db
      .list<Segment>('segment', videoId)
      .filter((segment) => segment.active)
      .sort((left, right) => left.order - right.order);
    const stageId =
      db
        .list<StageRevision>('stage', videoId)
        .filter((stage) => stage.stage === 'storyboard')
        .at(-1)?.id ?? 'storyboard';
    // 本次已写入或确认保留的段落，最后的停用步骤跳过它们。
    const handled = new Set<string>();
    let order = 0;

    for (const [shotIndex, shot] of shots.entries()) {
      const mode = resolveShotMode(shot, supportsReference);
      const signature = boardSegmentSignature(shot, video, mode);
      const own = segments.filter((segment) => segment.planSource?.boardShotId === shot.id);
      const unchanged =
        own.length > 0 &&
        own.every((segment) => segmentMatchesShot(segment, shot, video, supportsReference));

      if (unchanged) {
        // 旧的多段拆分在内容未变时原样保留，只升级签名并跟随分镜段顺序。
        for (const [partIndex, segment] of own.entries()) {
          handled.add(segment.id);
          const next: Segment = {
            ...segment,
            order: order++,
            title: own.length > 1 ? `${shot.title} · ${partIndex + 1}/${own.length}` : shot.title,
            planSource: {
              ...segment.planSource!,
              shotIndex,
              boardSignature: signature,
              boardSignatureVersion: BOARD_SIGNATURE_VERSION,
            },
          };
          if (JSON.stringify(next) === JSON.stringify(segment)) continue;
          // 写入会使版本号加一，已确认的段落同步推进确认版本，避免仅因调整顺序而失去确认。
          const confirmedRevision =
            segment.confirmedRevision === segment.revision
              ? segment.revision + 1
              : segment.confirmedRevision;
          db.put('segment', segment.id, { ...next, confirmedRevision }, segment.revision);
        }
        continue;
      }

      const productionShot = ensureProductionShot(db, video, shot, shotIndex, mode);
      const content = boardSegmentContent(db, shot, mode);
      const planSource: NonNullable<Segment['planSource']> = {
        boardShotId: shot.id,
        boardSignature: signature,
        boardSignatureVersion: BOARD_SIGNATURE_VERSION,
        stageId,
        shotIndex,
        partIndex: 0,
        partCount: 1,
      };
      const [primary, ...extraParts] = own;
      for (const part of extraParts) {
        db.put('segment', part.id, { ...part, active: false }, part.revision);
        handled.add(part.id);
      }
      if (primary) {
        // 内容变化：保留同一段落记录和生成历史；提示词需按新内容核对，已采用结果需复核。
        const hasPrompt = !!(primary.prompts.zh || primary.prompts.en);
        const updated: Segment = {
          ...primary,
          ...content,
          shotId: productionShot.id,
          order: order++,
          planSource,
          prompts: { ...primary.prompts, syncState: hasPrompt ? 'outdated' : 'synced' },
          continuationSource: undefined,
          confirmedRevision: undefined,
          continuityState: primary.adoptedResultId ? 'needs_review' : primary.continuityState,
        };
        db.put('segment', primary.id, updated, primary.revision);
        handled.add(primary.id);
      } else {
        const created = db.put(
          'segment',
          randomUUID(),
          {
            videoId,
            shotId: productionShot.id,
            order: order++,
            active: true,
            ...content,
            planSource,
            prompts: { zh: '', en: '', submitLanguage: 'en', syncState: 'synced' },
          },
          0,
          videoId,
        ).data as Segment;
        handled.add(created.id);
      }
    }

    // 分镜段已删除的段落停用；有分镜段时，创建视频时的占位段落也一并停用。
    for (const segment of segments) {
      if (handled.has(segment.id)) continue;
      if (!segment.planSource?.boardShotId && !shots.length) continue;
      db.put('segment', segment.id, { ...segment, active: false }, segment.revision);
    }
  });
}

/** 段落对应的分镜段；分镜段已删除或不属于本视频时返回 undefined。 */
export function boardShotForSegment(db: StudioDb, segment: Segment) {
  const shotId = segment.planSource?.boardShotId;
  const shot = shotId ? db.get<BoardShot>('board_shot', shotId)?.data : undefined;
  return shot?.active && shot.videoId === segment.videoId ? shot : undefined;
}

/**
 * 段落有没有可写成提示词的内容：本段简述或任一镜头文字有内容即可，
 * 简述和镜头任一部分单独都能生成视频（ADR-0006）。没有分镜段的段落看段落描述。
 */
export function segmentHasContent(db: StudioDb, segment: Segment): boolean {
  if (segment.description.trim()) return true;
  const shot = boardShotForSegment(db, segment);
  return !!shot?.shots.some((beat) => beat.text.trim());
}

export function assertBoardPlanSource(db: StudioDb, segment: Segment) {
  const source = segment.planSource;
  if (!source?.boardShotId) return;
  const shot = boardShotForSegment(db, segment);
  const video = db.require<Video>('video', segment.videoId);
  assert(
    shot && segmentMatchesShot(segment, shot, video, boardSupportsReference(db, video)),
    'STORYBOARD_CHANGED',
    '分镜已修改，请重新规划视频段落后再生成。',
  );
}

/**
 * 已采用但内容已改的关键帧，提交视频前提示复核，不阻止提交。
 * 多个镜头时序号用“、”连接，如“Shot 1、Shot 3 的关键帧需要复核”。
 */
export function keyframeReviewNotice(shot: BoardShot, video: Video): string | undefined {
  const numbers = shot.shots.flatMap((beat, index) =>
    keyframeNeedsReview(shot, beat, video) ? [`Shot ${index + 1}`] : [],
  );
  return numbers.length ? `${numbers.join('、')} 的关键帧需要复核` : undefined;
}
