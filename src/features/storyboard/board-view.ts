/** 分镜界面共用的派生数据：引用素材信息、分镜图版本与状态。只读，不改动镜头。 */
import type { Asset, AssetVersion, Workspace } from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import type { MentionChoice } from '../assets/reference-description';
import type { BoardImageKind, BoardShot } from './types';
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
    (asset) => asset.type !== 'frame' && (!asset.videoId || asset.videoId === workspace.video.id),
  );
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
  const description = removed.reduce(unlinkShotMention, shot.description);
  const motionIntent = removed.reduce(unlinkShotMention, shot.motionIntent);
  // 截取的画面只是参考图，不是剧本里的角色、场景或道具，不写进规划素材名称。
  const selectedNames = referenceVersionIds
    .map((id) => referenceAsset(workspace, id))
    .filter((asset) => asset && asset.type !== 'frame')
    .map((asset) => asset!.name);
  return {
    referenceVersionIds,
    description,
    motionIntent,
    assetNames: [...new Set([...missingReferenceNames(workspace, shot), ...selectedNames])],
  };
}

/** 起始帧与宫格的版本分属两个 frame 资产，按类型取各自的版本。 */
export function shotImageVersions(
  workspace: Workspace,
  shot: BoardShot,
  kind: BoardImageKind = shot.imageKind ?? 'frame',
) {
  const assetId = kind === 'grid' ? shot.gridAssetId : shot.imageAssetId;
  if (!assetId) return [];
  return workspace.assetVersions.filter((version) => version.assetId === assetId);
}

/** 镜头缩略图：优先已采用的分镜图，其次最近一次生成。 */
export function shotThumbnail(workspace: Workspace, shot: BoardShot) {
  return (
    workspace.assetVersions.find((version) => version.id === shot.adoptedVersionId) ??
    shotImageVersions(workspace, shot).at(-1)
  );
}

export function shotImageJobActive(workspace: Workspace, shot: BoardShot) {
  const assetIds = [shot.imageAssetId, shot.gridAssetId].filter(Boolean);
  return workspace.jobs.some((job) => assetIds.includes(job.assetId) && isJobFollowUpActive(job));
}

export function shotImageStatus(workspace: Workspace, shot: BoardShot) {
  if (shot.imageNeedsReview) return '待核对';
  if (shotImageJobActive(workspace, shot)) return '生成中';
  if (shot.adoptedVersionId) return '已采用';
  return shotImageVersions(workspace, shot).length ? '待采用' : '未生成';
}
