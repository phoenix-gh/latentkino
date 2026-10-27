/**
 * 提示词请求的唯一入口。各业务 service 只调用 resolvePrompt，不直接判断某个环节属于
 * 旧版全局模板还是视频套装；环节族由注册表决定，来源规则见 template-source。
 */
import type { StudioDb } from '../../storage/database';
import { assert, type Mode } from '../../shared/domain';
import { getOperation } from './operations';
import type { PromptKey, PromptPairTemplate } from './catalog';
import type { PromptOperation } from './preset-types';
import { PromptTemplateService } from './service';
import { resolveVideoRequest } from './request-resolver';
import type { PromptValues } from './template-runtime';

export interface ResolvePromptInput {
  operation: PromptOperation;
  values: PromptValues;
  videoId?: string;
  workflowId?: string;
  generationMode?: Mode;
  templateOverride?: PromptPairTemplate;
}

export function resolvePrompt(db: StudioDb | undefined, input: ResolvePromptInput) {
  const operation = getOperation(input.operation);
  assert(operation, 'INVALID_TEMPLATE', '未知的 LLM 提示词环节。');
  if (operation.family === 'continuous') {
    assert(db && input.videoId, 'INVALID_TEMPLATE', '持续镜头环节需要当前视频。');
    return resolveVideoRequest(db, { ...input, videoId: input.videoId });
  }
  // 分镜与工具环节暂不支持草稿覆盖，预览草稿仍走各自的 previewTemplate。
  assert(!input.templateOverride, 'INVALID_TEMPLATE');
  const templates = new PromptTemplateService(db);
  const scoped = input.videoId ? templates.forVideo(input.videoId) : templates;
  return scoped.request(input.operation as PromptKey, input.values);
}
