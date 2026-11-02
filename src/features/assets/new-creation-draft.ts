/**
 * 新建图片创作的本机草稿：判断是否有未存入素材的创作内容，以及新建时丢弃哪些字段。
 * 未存入的生成结果只能从这份草稿找回，所以丢弃前由页面先询问。
 */
import type { ImageCreationDraft } from './image-creation-selection';

/** 新建创作的草稿键；已有素材的草稿按素材编号单独保存。 */
export function newCreationDraftKey(projectId: string): string {
  return `image-creation-draft:${projectId}:new`;
}

/** 只选过模型、尺寸的草稿不算未完成的创作，打开时不必询问。 */
export function hasCreationContent(draft: ImageCreationDraft): boolean {
  return (
    !!draft.name?.trim() ||
    !!draft.brief?.trim() ||
    !!draft.design?.trim() ||
    !!draft.referenceImages?.length ||
    !!draft.creationIds?.length
  );
}

/** 新建时只保留生成选择，名称、描述、参考图、提示词和生成结果一并丢弃。 */
export function withoutCreationContent(draft: ImageCreationDraft): ImageCreationDraft {
  const kept: ImageCreationDraft = {};
  if (draft.source !== undefined) kept.source = draft.source;
  if (draft.workflowId !== undefined) kept.workflowId = draft.workflowId;
  if (draft.providerId !== undefined) kept.providerId = draft.providerId;
  if (draft.modelId !== undefined) kept.modelId = draft.modelId;
  if (draft.model !== undefined) kept.model = draft.model;
  if (draft.manualApi !== undefined) kept.manualApi = draft.manualApi;
  if (draft.size !== undefined) kept.size = draft.size;
  return kept;
}

export function readNewCreationDraft(projectId: string): ImageCreationDraft {
  try {
    return JSON.parse(localStorage.getItem(newCreationDraftKey(projectId)) ?? '{}');
  } catch {
    return {};
  }
}

export function discardNewCreationContent(projectId: string) {
  try {
    localStorage.setItem(
      newCreationDraftKey(projectId),
      JSON.stringify(withoutCreationContent(readNewCreationDraft(projectId))),
    );
  } catch {
    // 浏览器存储不可用时没有可丢弃的草稿。
  }
}
