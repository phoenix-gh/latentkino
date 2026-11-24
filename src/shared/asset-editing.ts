import type {
  Asset,
  AssetDraft,
  AssetEditableContent,
  AssetVersion,
  Job,
  Workspace,
} from './domain';
import { assetSummary, assetSummaryFields, type LibraryImageType } from './asset-content';

/** 草稿和生成快照只包含可编辑内容，素材身份及正式图片始终由正式记录管理。 */
export function assetEditableContent(asset: AssetEditableContent): AssetEditableContent {
  return {
    name: asset.name,
    type: asset.type,
    ...assetSummaryFields(asset.type, assetSummary(asset)),
    design: asset.design,
    referenceImages: asset.referenceImages?.map((image) => ({
      id: image.id,
      projectId: image.projectId,
      fileId: image.fileId,
      name: image.name,
      revision: image.revision,
      createdAt: image.createdAt,
      updatedAt: image.updatedAt,
    })),
    prompt: asset.prompt,
    promptDesignRevision: asset.promptDesignRevision,
    templateSelections: asset.templateSelections
      ? {
          design: asset.templateSelections.design,
          imagePrompt: asset.templateSelections.imagePrompt,
          composition: asset.templateSelections.composition,
        }
      : undefined,
  };
}

export function assetWithDraft(asset: Asset, draft: AssetDraft): Asset {
  // 完整覆盖可编辑字段，已清空的可选内容不能从正式素材重新出现。
  return { ...asset, ...assetEditableContent(draft.content) };
}

/** 图片保存可能早于任务成功；缺失来源的旧图只能继续作为已经采纳的正式图片。 */
export function latestAssetCandidate(
  asset: Asset,
  versions: AssetVersion[],
  jobs: Job[],
): AssetVersion | undefined {
  return assetHistoryVersions(asset, versions, jobs).at(-1);
}

export function assetHistoryVersions(
  asset: Asset,
  versions: AssetVersion[],
  jobs: Job[],
): AssetVersion[] {
  return versions.filter((version) => {
    if (
      version.projectId !== asset.projectId ||
      (version.assetId !== asset.id && version.id !== asset.sourceAssetVersionId)
    )
      return false;
    if (!version.sourceJobId) return true;
    const job = jobs.find((candidate) => candidate.id === version.sourceJobId);
    if (!job) return version.id === asset.adoptedVersionId;
    return (
      job.status === 'succeeded' &&
      job.projectId === version.projectId &&
      (!job.assetId || job.assetId === version.assetId)
    );
  });
}

export type AssetImageChoice = { assetId: string; name: string; versionId: string; fileId: string };

/** 封面与剪辑固定选中时的图片版本。未采纳时取最近一张可用图片。 */
export function assetImageChoices(
  workspace: Workspace,
  type: LibraryImageType,
): AssetImageChoice[] {
  return workspace.assets.flatMap((asset) => {
    if (asset.type !== type || asset.deletedAt || (type === 'other' && asset.videoId)) return [];
    const versions = assetHistoryVersions(asset, workspace.assetVersions, workspace.jobs);
    const version = versions.find((item) => item.id === asset.adoptedVersionId) ?? versions.at(-1);
    return version
      ? [{ assetId: asset.id, name: asset.name, versionId: version.id, fileId: version.fileId }]
      : [];
  });
}
