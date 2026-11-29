/**
 * 封面参考素材与 @ 引用辅助函数（对齐图片生成工具 ReferenceDescriptionEditor）：
 * - 将项目素材（角色/道具/场景）、上传参考图和系列示例封面统一整理为可展示、可 @ 引用的参考项；
 * - LLM 生成封面提示词后，自动将返回的角色名关联为 @[名称](versionId) 行内引用标签。
 */
import type { Asset, AssetVersion, Workspace } from '../../shared/domain';
import type { CoverPlatformPlan, CoverTemplate } from '../../shared/cover';
import type { MentionChoice } from '../assets/reference-description';

export interface CoverReferenceItem {
  id: string;
  kind: 'asset' | 'upload' | 'sample';
  fileId: string;
  label: string;
  assetId?: string;
  versionNumber?: number;
}

const EXISTING_MENTION = /@\[[^\]\n]+\]\([a-zA-Z0-9-]+\)/g;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findAssetVersion(workspace: Workspace, asset: Asset): AssetVersion | undefined {
  const byId = (versionId: string | undefined) =>
    versionId ? workspace.assetVersions.find((item) => item.id === versionId) : undefined;
  const versions = workspace.assetVersions.filter((item) => item.assetId === asset.id);
  return byId(asset.adoptedVersionId) ?? versions.at(-1) ?? byId(asset.sourceAssetVersionId);
}

/** 按角色名称查找当前视频可用的角色素材与图片版本（本集素材优先于共享素材）。 */
export function resolveCharacterVersionIds(workspace: Workspace, names: string[]): string[] {
  const characters = workspace.assets.filter(
    (asset) => asset.type === 'character' && !asset.deletedAt,
  );
  const versionIds: string[] = [];
  for (const rawName of names) {
    const name = rawName.trim();
    if (!name) continue;
    const matches = characters.filter((asset) => asset.name.trim() === name);
    const chosen =
      matches.find((asset) => asset.videoId === workspace.video.id) ??
      matches.find((asset) => !asset.videoId);
    if (!chosen) continue;
    const version = findAssetVersion(workspace, chosen);
    if (version && !versionIds.includes(version.id)) {
      versionIds.push(version.id);
    }
  }
  return versionIds;
}

/** 构造当前平台封面已挂载的全部参考项，顺序与后台提交给生图模型的参考图顺序一致。 */
export function resolveCoverReferences(
  workspace: Workspace,
  template: CoverTemplate,
  plan: CoverPlatformPlan,
): CoverReferenceItem[] {
  const items: CoverReferenceItem[] = [];
  const seenIds = new Set<string>();

  const assetVersionIds =
    plan.referenceAssetVersionIds !== undefined
      ? plan.referenceAssetVersionIds
      : resolveCharacterVersionIds(workspace, plan.characterNames);

  for (const versionId of assetVersionIds) {
    if (seenIds.has(versionId)) continue;
    const version = workspace.assetVersions.find((item) => item.id === versionId);
    if (!version) continue;
    const asset = workspace.assets.find((item) => item.id === version.assetId && !item.deletedAt);
    if (!asset) continue;
    seenIds.add(versionId);
    const sameAssetVersions = workspace.assetVersions.filter(
      (item) => item.assetId === version.assetId,
    );
    const versionIndex = sameAssetVersions.findIndex((item) => item.id === version.id);
    items.push({
      id: version.id,
      kind: 'asset',
      fileId: version.fileId,
      label: asset.name.trim() || '素材',
      assetId: asset.id,
      versionNumber: versionIndex >= 0 ? versionIndex + 1 : undefined,
    });
  }

  let uploadIndex = 0;
  for (const uploaded of plan.referenceImages ?? []) {
    if (seenIds.has(uploaded.id)) continue;
    uploadIndex += 1;
    seenIds.add(uploaded.id);
    items.push({
      id: uploaded.id,
      kind: 'upload',
      fileId: uploaded.fileId,
      label: uploaded.name.trim() || `参考图${uploadIndex}`,
    });
  }

  const useSample = plan.useSampleReference ?? template.sampleFileIds.length > 0;
  if (useSample && template.sampleFileIds.length > 0) {
    const sampleFileId = template.sampleFileIds[0];
    items.push({
      id: `sample-${sampleFileId}`,
      kind: 'sample',
      fileId: sampleFileId,
      label: '示例封面',
    });
  }

  return items;
}

export function coverReferenceMentionChoices(items: CoverReferenceItem[]): MentionChoice[] {
  return items.map((item) => ({ id: item.id, label: item.label }));
}

/**
 * 将 LLM 输出的纯文本提示词里首次/各次出现的素材名称自动转为 @[名称](versionId) 引用标签，
 * 跳过已有的 @[...](...) 标签，避免重复嵌套。
 */
export function linkAssetMentionsInPrompt(
  prompt: string,
  items: Pick<CoverReferenceItem, 'id' | 'label'>[],
): string {
  const candidates = items
    .filter((item) => item.label.trim().length > 0)
    .sort((first, second) => second.label.length - first.label.length);
  if (!candidates.length || !prompt) return prompt;

  const segments: { text: string; isMention: boolean }[] = [];
  let offset = 0;
  for (const match of prompt.matchAll(EXISTING_MENTION)) {
    if (match.index > offset) {
      segments.push({ text: prompt.slice(offset, match.index), isMention: false });
    }
    segments.push({ text: match[0], isMention: true });
    offset = match.index + match[0].length;
  }
  if (offset < prompt.length) {
    segments.push({ text: prompt.slice(offset), isMention: false });
  }

  const pattern = new RegExp(
    candidates
      .map((item) => {
        const escaped = escapeRegex(item.label);
        return /^[A-Za-z0-9_]+$/.test(item.label) ? `\\b${escaped}\\b` : escaped;
      })
      .join('|'),
    'g',
  );
  const byLabel = new Map(candidates.map((item) => [item.label, item]));

  return segments
    .map((segment) => {
      if (segment.isMention) return segment.text;
      return segment.text.replace(pattern, (matched) => {
        const target = byLabel.get(matched);
        return target ? `@[${target.label}](${target.id})` : matched;
      });
    })
    .join('');
}
