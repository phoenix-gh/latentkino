/** 分镜界面共用的派生数据：引用素材信息、分镜图版本与状态。只读，不改动镜头。 */
import { isDesignAsset } from '../../shared/asset-content';
import type { Asset, AssetVersion, Workspace } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import type { MentionChoice } from '../assets/reference-description';
import { LAST_FRAME_ID, type BoardImageTarget, type BoardShot, type ShotKeyframe } from './types';
import { unlinkShotMention } from './shot-text';

export type BoardReference = {
  versionId: string;
  version?: AssetVersion;
  asset?: Asset;
  /** 在所属素材中的版本序号，从 1 开始。 */
  versionNumber: number;
};

/** 分镜可引用的素材：本集素材和共享素材，不含分镜图本身。 */
export function boardAssets(workspace: Workspace) {
  return workspace.assets.filter(
    (asset) => isDesignAsset(asset) && (!asset.videoId || asset.videoId === workspace.video.id),
  );
}

/** 镜头关键帧或段尾帧（beatId 为 LAST_FRAME_ID）。 */
export function keyframeAt(shot: BoardShot, beatId: string): ShotKeyframe | undefined {
  if (beatId === LAST_FRAME_ID) return shot.lastFrame;
  return shot.shots.find((beat) => beat.id === beatId)?.keyframe;
}

/**
 * 关键帧“从素材选择”可选的图片：本集的截取画面和其他关键帧图片（含已移除关键帧留下的图片），
 * 再加角色、场景、道具素材。当前关键帧自己的素材、宫格故事板和视频封面不列出。
 */
export function keyframeSourceAssets(workspace: Workspace, shot: BoardShot, beatId: string) {
  const own = keyframeAt(shot, beatId)?.assetId;
  const coverAssetIds = new Set(
    [
      workspace.video.cover?.assetId,
      workspace.video.cover?.portraitAssetId,
      ...Object.values(workspace.video.cover?.platforms ?? {}).map((plan) => plan?.assetId),
    ].filter(Boolean),
  );
  const frames = workspace.assets.filter(
    (asset) =>
      asset.type === 'frame' &&
      asset.videoId === workspace.video.id &&
      !asset.deletedAt &&
      asset.id !== own &&
      asset.id !== shot.gridAssetId &&
      // 视频封面的底图（横版与各平台独立封面）不是画面素材，不能选作关键帧。
      !coverAssetIds.has(asset.id) &&
      workspace.assetVersions.some((version) => version.assetId === asset.id),
  );
  return [...frames, ...boardAssets(workspace).filter((asset) => !asset.deletedAt)];
}

/** 引用版本可能来自本集素材，也可能是从共享素材带入本集的来源版本。 */
export function referenceAsset(workspace: Workspace, versionId: string): Asset | undefined {
  const assets = boardAssets(workspace);
  const episodeAsset = assets.find(
    (asset) =>
      asset.videoId === workspace.video.id &&
      (asset.adoptedVersionId === versionId || asset.sourceAssetVersionId === versionId),
  );
  if (episodeAsset) return episodeAsset;
  const version = workspace.assetVersions.find((item) => item.id === versionId);
  return [...assets, ...capturedFrames(workspace)].find((asset) => asset.id === version?.assetId);
}

/**
 * 用户从分镜段视频里手动截取的画面：本集的 frame 素材，版本记录了截取位置。
 * 分镜图、宫格和接用的尾帧没有截取位置，不在其中。
 */
export function capturedFrames(workspace: Workspace): Asset[] {
  const capturedAssetIds = new Set(
    workspace.assetVersions
      .filter((version) => version.sourceFramePoint)
      .map((version) => version.assetId),
  );
  return workspace.assets.filter(
    (asset) =>
      asset.type === 'frame' &&
      asset.videoId === workspace.video.id &&
      !asset.deletedAt &&
      capturedAssetIds.has(asset.id),
  );
}

export type FrameCaptureSource = { shot: BoardShot; resultId: string; fileId: string };

/**
 * 可截取画面的来源：除当前段外、已采用视频的分镜段，按分镜顺序排列。
 * 默认选当前段之前最近的一段，常见用途是接住上一段的结尾；没有时选第一个来源。
 */
export function frameCaptureSources(
  workspace: Workspace,
  shots: BoardShot[],
  currentShotId: string,
): { options: FrameCaptureSource[]; defaultShotId?: string } {
  const ordered = [...shots].sort((first, second) => first.order - second.order);
  const options = ordered.flatMap((shot) => {
    if (shot.id === currentShotId) return [];
    const segment = workspace.segments.find(
      (item) => item.planSource?.boardShotId === shot.id && item.adoptedResultId,
    );
    const result = workspace.results.find((item) => item.id === segment?.adoptedResultId);
    return result ? [{ shot, resultId: result.id, fileId: result.fileId }] : [];
  });
  const currentOrder = ordered.find((shot) => shot.id === currentShotId)?.order ?? 0;
  const previous = options.filter((option) => option.shot.order < currentOrder).at(-1);
  return { options, defaultShotId: (previous ?? options[0])?.shot.id };
}

export function boardReferences(workspace: Workspace, shot: BoardShot): BoardReference[] {
  return shot.referenceVersionIds.map((versionId) => {
    const version = workspace.assetVersions.find((item) => item.id === versionId);
    const versionNumber =
      workspace.assetVersions
        .filter((item) => item.assetId === version?.assetId)
        .findIndex((item) => item.id === versionId) + 1;
    return { versionId, version, asset: referenceAsset(workspace, versionId), versionNumber };
  });
}

/** 编辑器中 @ 引用显示素材名；同名素材的不同版本补上版本号区分。 */
export function referenceMentionChoices(references: BoardReference[]): MentionChoice[] {
  return references.map((reference) => {
    const name = reference.asset?.name ?? '素材已不可用';
    const sameName = references.filter((other) => other.asset?.name === name).length > 1;
    return {
      id: reference.versionId,
      label: sameName ? `${name} v${reference.versionNumber}` : name,
    };
  });
}

/** 未匹配到素材图片的规划名称：没有任何已选引用对应这个名称。 */
export function missingReferenceNames(workspace: Workspace, shot: BoardShot) {
  return (
    shot.missingAssetNames?.filter(
      (name) =>
        !shot.referenceVersionIds.some(
          (versionId) => referenceAsset(workspace, versionId)?.name === name,
        ),
    ) ?? []
  );
}

/** 改变引用后同步规划名称：保留仍缺失的名称，并移除被删引用在文字中的标签。 */
export function shotWithReferences(
  workspace: Workspace,
  shot: BoardShot,
  referenceVersionIds: string[],
): Partial<BoardShot> {
  const removed = shot.referenceVersionIds.filter((id) => !referenceVersionIds.includes(id));
  const unlink = (text: string) => removed.reduce(unlinkShotMention, text);
  const description = unlink(shot.description);
  const shots = shot.shots.map((beat) => ({
    ...beat,
    text: unlink(beat.text),
  }));
  // 截取的画面只是参考图，不是剧本里的角色、场景或道具，不写进规划素材名称。
  const selectedNames = referenceVersionIds
    .map((id) => referenceAsset(workspace, id))
    .filter((asset) => asset && isDesignAsset(asset))
    .map((asset) => asset!.name);
  return {
    referenceVersionIds,
    description,
    shots,
    assetNames: [...new Set([...missingReferenceNames(workspace, shot), ...selectedNames])],
  };
}

/** 分镜图栏编辑对象对应的 frame 素材：宫格挂在分镜段上，关键帧挂在各自的镜头上。 */
export function targetAssetId(shot: BoardShot, target: BoardImageTarget): string | undefined {
  if (target.kind === 'grid') return shot.gridAssetId;
  return keyframeAt(shot, target.beatId)?.assetId;
}

/** 编辑对象当前采用的版本。 */
export function targetAdoptedVersionId(
  shot: BoardShot,
  target: BoardImageTarget,
): string | undefined {
  if (target.kind === 'grid') return shot.adoptedVersionId;
  return keyframeAt(shot, target.beatId)?.adoptedVersionId;
}

export function shotImageVersions(
  workspace: Workspace,
  shot: BoardShot,
  target: BoardImageTarget = { kind: 'grid' },
) {
  const assetId = targetAssetId(shot, target);
  if (!assetId) return [];
  return workspace.assetVersions.filter((version) => version.assetId === assetId);
}

/** 缩略图：优先已采用的版本，其次最近一次生成。 */
export function shotThumbnail(
  workspace: Workspace,
  shot: BoardShot,
  target: BoardImageTarget = { kind: 'grid' },
) {
  const adopted = targetAdoptedVersionId(shot, target);
  return (
    workspace.assetVersions.find((version) => version.id === adopted) ??
    shotImageVersions(workspace, shot, target).at(-1)
  );
}

/** 已采用但内容已改的关键帧，按服务端算好的复核状态列出镜头序号。 */
export function keyframeReviewText(shot: BoardShot): string | undefined {
  const numbers = shot.shots.flatMap((beat, index) =>
    beat.keyframe?.needsReview ? [`Shot ${index + 1}`] : [],
  );
  return numbers.length ? `${numbers.join('、')} 的关键帧需要复核` : undefined;
}

/**
 * 分镜段在列表和总览里的预览图：优先首帧或第一张已采用的关键帧，其次宫格故事板。
 */
export function shotPreview(workspace: Workspace, shot: BoardShot) {
  const keyframe = shot.shots.find((beat) => beat.keyframe?.adoptedVersionId);
  const version = keyframe
    ? workspace.assetVersions.find((item) => item.id === keyframe.keyframe!.adoptedVersionId)
    : undefined;
  return version ?? shotThumbnail(workspace, shot);
}

export function shotImageJobActive(
  workspace: Workspace,
  shot: BoardShot,
  target?: BoardImageTarget,
) {
  const assetIds = target
    ? [targetAssetId(shot, target)].filter(Boolean)
    : [shot.gridAssetId, ...shot.shots.map((beat) => beat.keyframe?.assetId)].filter(Boolean);
  return workspace.jobs.some((job) => assetIds.includes(job.assetId) && isJobFollowUpActive(job));
}

/** 编辑对象的状态：需复核、生成中、已采用、待采用或未生成。 */
export function shotImageStatus(
  workspace: Workspace,
  shot: BoardShot,
  target: BoardImageTarget = { kind: 'grid' },
) {
  const keyframe = target.kind === 'keyframe' ? keyframeAt(shot, target.beatId) : undefined;
  const needsReview = target.kind === 'grid' ? shot.imageNeedsReview : keyframe?.needsReview;
  if (needsReview) return '需复核';
  if (shotImageJobActive(workspace, shot, target)) return '生成中';
  if (targetAdoptedVersionId(shot, target)) return '已采用';
  return shotImageVersions(workspace, shot, target).length ? '待采用' : '待生成';
}
