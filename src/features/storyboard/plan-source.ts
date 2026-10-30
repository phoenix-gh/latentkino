/**
 * 分镜段与视频段落的对应关系。
 *
 * 分镜段是唯一的可编辑来源，视频段落由它按段增量同步（见 ADR-0002）：
 * 内容未变的段落保留提示词和采用结果；内容变化时原地更新同一段落记录，保留生成历史。
 * 段落记录的签名有两个版本：v1 为旧的整体规划签名（含顺序、标题和分镜图提示词），
 * v2 只含影响视频的内容及解析后的生成方式，调整顺序或改名不再使视频失效。
 */
import { createHash, randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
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
  adoptsGrid,
  resolveShotMode,
  SHOT_MODES,
  workflowSupportsReference,
  type ShotMode,
} from './shot-mode';
import { shotTextForModel } from './shot-text';

export const BOARD_SIGNATURE_VERSION = 2;

/** v1：旧版整体规划签名，仅用于校验升级前生成的段落。 */
export function boardPlanSignature(shot: BoardShot, video: Video) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        id: shot.id,
        active: shot.active,
        order: shot.order,
        title: shot.title,
        description: shot.description,
        motionIntent: shot.motionIntent,
        seconds: shot.seconds,
        references: shot.referenceVersionIds,
        assetNames: shot.assetNames ?? [],
        image: shot.adoptedVersionId,
        mode: shot.generationMode,
        adoptedSourceSignature: shot.adoptedSourceSignature,
        prompt: shot.imagePrompt,
        spec: video.spec,
      }),
    )
    .digest('hex');
}

/** v2：只包含会改变视频内容的字段；标题、顺序和分镜图提示词不在其中。 */
export function boardSegmentSignature(shot: BoardShot, video: Video, mode: ShotMode) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        description: shot.description,
        motionIntent: shot.motionIntent,
        seconds: shot.seconds,
        references: shot.referenceVersionIds,
        image: mode === 'I2VA' ? shot.adoptedVersionId : undefined,
        // 未采用宫格时为 undefined，序列化时省略，已有段落的签名保持不变。
        storyboard: mode === 'Reference' && adoptsGrid(shot) ? shot.adoptedVersionId : undefined,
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
  if (!source?.boardSignature) return false;
  if (source.boardSignatureVersion === BOARD_SIGNATURE_VERSION)
    return (
      source.boardSignature ===
      boardSegmentSignature(shot, video, resolveShotMode(shot, supportsReference))
    );
  return source.boardSignature === boardPlanSignature(shot, video);
}

/**
 * 分镜段在视频段落中的引用：首帧生视频时起始帧排第一，其余参考素材随后保留；
 * 参考生视频采用宫格时，宫格故事板排在所有参考素材之后，文字中的“图n”编号因此不变。
 */
function boardSegmentReferences(db: StudioDb, shot: BoardShot, mode: ShotMode): AssetRef[] {
  const references = shot.referenceVersionIds.flatMap((versionId) => {
    const version = db.get<AssetVersion>('asset_version', versionId)?.data;
    const asset = version ? db.get<Asset>('asset', version.assetId)?.data : undefined;
    return version ? [{ assetVersionId: versionId, role: asset?.type ?? 'character' }] : [];
  });
  const grid = adoptsGrid(shot);
  const ordered =
    mode === 'I2VA' && shot.adoptedVersionId && !grid
      ? [{ assetVersionId: shot.adoptedVersionId, role: 'first_frame' }, ...references]
      : mode === 'Reference' && grid
        ? [...references, { assetVersionId: shot.adoptedVersionId!, role: 'storyboard' }]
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
    motionIntent: shotTextForModel(
      shot.motionIntent,
      shot.referenceVersionIds,
      mode === 'Reference',
    ),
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
    if ((video.productionMode ?? 'storyboard') !== 'storyboard') return;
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

function hasLegacyContent(segment: Segment) {
  return !!(
    segment.description.trim() ||
    segment.prompts.zh.trim() ||
    segment.prompts.en.trim() ||
    segment.adoptedResultId
  );
}

/**
 * 旧版直接“规划段落”的视频没有分镜段。首次打开分镜时按制作镜头建立分镜段并挂接已有段落，
 * 段落内容、提示词和采用结果保持不变；之后编辑分镜段时按分镜段规则同步。
 * 已有分镜段或分镜规划记录的视频不处理，避免与分镜规划迁移重复。
 */
export function linkLegacySegments(db: StudioDb, videoId: string): void {
  db.transaction(() => {
    const video = db.require<Video>('video', videoId);
    if ((video.productionMode ?? 'storyboard') !== 'storyboard') return;
    if (db.list<BoardShot>('board_shot', videoId).length) return;
    if (db.list<StageRevision>('stage', videoId).some((stage) => stage.stage === 'storyboard'))
      return;
    const legacy = db
      .list<Segment>('segment', videoId)
      .filter((segment) => segment.active && !segment.planSource?.boardShotId)
      .sort((left, right) => left.order - right.order);
    if (!legacy.some(hasLegacyContent)) return;
    const supportsReference = boardSupportsReference(db, video);
    // 旧版按工作流时长拆出的多段共用同一个制作镜头，合为一个分镜段。
    const groups = new Map<string, Segment[]>();
    for (const segment of legacy)
      groups.set(segment.shotId, [...(groups.get(segment.shotId) ?? []), segment]);
    for (const [order, parts] of [...groups.values()].entries()) {
      const [first] = parts;
      const mode = SHOT_MODES.find((item) => item === first.generationMode);
      const shot = db.put(
        'board_shot',
        randomUUID(),
        {
          videoId,
          order,
          title: first.title.replace(/ · \d+\/\d+$/, ''),
          description: first.description,
          motionIntent: '',
          seconds: parts.reduce((sum, part) => sum + part.plannedSeconds, 0),
          referenceVersionIds: [...new Set(first.references.map((ref) => ref.assetVersionId))],
          imagePrompt: { zh: '', en: '' },
          ...(mode ? { generationMode: mode } : {}),
          active: true,
        },
        0,
        videoId,
      ).data as BoardShot;
      const signature = boardSegmentSignature(
        shot,
        video,
        resolveShotMode(shot, supportsReference),
      );
      for (const [partIndex, part] of parts.entries())
        db.put(
          'segment',
          part.id,
          {
            ...part,
            confirmedRevision:
              part.confirmedRevision === part.revision ? part.revision + 1 : part.confirmedRevision,
            planSource: {
              stageId: part.planSource?.stageId ?? 'legacy',
              ...part.planSource,
              shotIndex: order,
              partIndex,
              partCount: parts.length,
              boardShotId: shot.id,
              boardSignature: signature,
              boardSignatureVersion: BOARD_SIGNATURE_VERSION,
            },
          },
          part.revision,
        );
    }
  });
}

/** 段落对应的分镜段；分镜段已删除或不属于本视频时返回 undefined。 */
export function boardShotForSegment(db: StudioDb, segment: Segment) {
  const shotId = segment.planSource?.boardShotId;
  const shot = shotId ? db.get<BoardShot>('board_shot', shotId)?.data : undefined;
  return shot?.active && shot.videoId === segment.videoId ? shot : undefined;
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
