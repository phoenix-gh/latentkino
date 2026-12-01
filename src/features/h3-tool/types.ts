import type { GenerationResult, Job, Mode, VideoResolution } from '../../shared/domain';
import type { ShotBeat } from '../storyboard/types';
import type { ReferenceRetention } from '../../shared/reference-retention';

export type ToolMediaKind = 'image' | 'video' | 'audio';
export type ToolBoardTarget =
  { kind: 'grid' } | { kind: 'keyframe'; shotId: string } | { kind: 'last_frame' };
export interface ToolBoardVersion {
  id: string;
  fileId: string;
  name: string;
  signature: string;
}
export interface ToolBoardDraft {
  prompt: { zh: string; en: string };
  promptSignatures?: { zh?: string; en?: string };
  language?: 'zh' | 'en';
  adopted?: ToolBoardVersion;
  imports: ToolBoardVersion[];
  role?: 'first' | 'last';
}
export interface ToolStoryboard {
  sessionId: string;
  grid: ToolBoardDraft;
  keyframes: Record<string, ToolBoardDraft>;
  lastFrame: ToolBoardDraft;
}

export interface ToolMedia {
  retention?: ReferenceRetention;
  fileId: string;
  name: string;
  kind: ToolMediaKind;
}
export interface ToolShot extends ShotBeat {
  enabled?: boolean;
}

export interface H3ToolInput {
  /** 视频制作记录 ID，用于关联输入与任务快照。 */
  archiveId?: string;
  mode: Mode;
  prompt: string;
  autoRewrite: boolean;
  resolution: VideoResolution;
  aspectRatio: string;
  seconds: number;
  seed: number;
  serviceId?: string;
  firstFrame?: ToolMedia;
  lastFrame?: ToolMedia;
  references: ToolMedia[];
  /** 可选的逐镜头描述；旧草稿没有该字段时继续使用单段提示词。 */
  shots?: ToolShot[];
  storyboard?: ToolStoryboard;
}

/** 工具输入独立保存，不创建项目或素材库；执行快照只携带当前模式实际使用的文件。 */
export interface ToolSnapshot {
  kind: 'h3-video' | 'h3-image' | 'h3-board' | 'speech' | 'music';
  /** 用户自定义名称（例如音乐制作重命名）；为空时界面回退显示工作流名称。 */
  title?: string;
  input: H3ToolInput;
  media: ToolMedia[];
  imageOptions?: {
    aspectRatio: string;
    resolution: import('./image-options').ImageToolResolution;
    target?: import('../../shared/domain').ImageGenerationTarget;
  };
  musicOptions?: {
    lyrics?: string;
    negativePrompt?: string;
  };
  /** 工作流暴露给界面「高级参数」的自定义覆写值（按 ExposedWorkflowParam.id 索引）。 */
  extraParams?: Record<string, string | number | boolean>;
  board?: { sessionId: string; target: ToolBoardTarget; signature: string };
}

export type ToolHistoryItem = Job & { results: GenerationResult[] };

export const H3_TOOL_SCOPE = 'h3-tool';

export const DEFAULT_H3_INPUT: H3ToolInput = {
  mode: 'T2VA',
  prompt: '',
  autoRewrite: false,
  resolution: '720p',
  aspectRatio: '16:9',
  seconds: 5,
  seed: -1,
  references: [],
};

export const H3_TOOL_MODES: { mode: Mode; label: string; description: string }[] = [
  { mode: 'T2VA', label: '文生视频', description: '从文字开始' },
  { mode: 'I2VA', label: '首帧', description: '从图片向后发展' },
  { mode: 'L2VA', label: '尾帧', description: '以图片收束结尾' },
  { mode: 'FL2VA', label: '首尾帧', description: '连接两个画面' },
  { mode: 'Reference', label: '参考', description: '图片、视频与声音' },
];
