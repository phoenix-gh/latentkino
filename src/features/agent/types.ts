/**
 * 外部 agent 推送给工具箱的草稿。后台校验并转换后保存，界面打开对应页面时取出填入；
 * 只覆盖草稿中给出的字段，其余输入保持用户当前的内容。
 */
import type { H3ToolInput, ToolMedia } from '../h3-tool/types';
import type { ImageToolResolution } from '../h3-tool/image-options';

export type AgentToolboxKind = 'image' | 'video';

export interface AgentImageDraft {
  prompt: string;
  aspectRatio?: string;
  resolution?: ImageToolResolution;
  references?: ToolMedia[];
}

/** 视频草稿的提示词和镜头文字已转换为编辑器的素材引用格式。 */
export type AgentVideoDraft = Pick<H3ToolInput, 'mode' | 'prompt'> &
  Partial<
    Pick<
      H3ToolInput,
      | 'aspectRatio'
      | 'resolution'
      | 'seconds'
      | 'autoRewrite'
      | 'references'
      | 'firstFrame'
      | 'lastFrame'
      | 'shots'
    >
  >;

export type AgentToolboxDraft =
  | { kind: 'image'; draft: AgentImageDraft; createdAt: string }
  | { kind: 'video'; draft: AgentVideoDraft; createdAt: string };

/** 后台保存草稿后发出的界面事件。 */
export const AGENT_DRAFT_EVENT = 'agent.draft';
