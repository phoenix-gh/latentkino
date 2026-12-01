import type { ProductionMode, ProjectProductionMode } from './production-flows';
import type { AssetTemplateAssetType, AssetTemplateSelection } from './asset-template';
import type { VideoVisualStyle, StylePreset } from './visual-style';
import type { CoverTemplate, VideoCover } from './cover';
import type {
  ContinuousSettings,
  FramePoint,
  FrameSource,
  ClipSelection,
} from '../features/continuous/types';
export type Id = string;
export type Language = 'zh' | 'en';
export const STAGES = [
  'brief',
  'script',
  'assets',
  'storyboard',
  'plan',
  'review',
  'export',
  'cover',
] as const;
export type Stage = (typeof STAGES)[number];
export const PUBLISH_VIDEO_LABEL = '发布视频';
export const STAGE_LABELS = [
  '创意开发',
  '创意与脚本',
  '素材准备',
  '分镜设计',
  '视频生成',
  '镜头验收',
  '成片剪辑',
  PUBLISH_VIDEO_LABEL,
];
export type StageStatus = 'editing' | 'pending_confirmation' | 'confirmed' | 'needs_update';
export interface Entity {
  id: Id;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
/** 分辨率档位；1080p 及以上通过放大工作流得到，见 shared/video-resolution。 */
export type VideoResolution = '480p' | '720p' | '1080p' | '2k' | '4k';
export interface VideoSpec {
  aspectRatio: string;
  width: number;
  height: number;
  fps: number;
  /** 目标时长（秒）；'auto' 表示不固定，由剧本按剧情需要决定。 */
  targetSeconds: number | 'auto';
  /** 生成档位；旧视频没有此字段，按 720p 处理。 */
  resolution?: VideoResolution;
}
export const DEFAULT_SPEC: VideoSpec = {
  aspectRatio: '16:9',
  width: 1920,
  height: 1080,
  fps: 24,
  targetSeconds: 25,
};
export interface ModelRef {
  providerId: Id;
  modelId: Id;
}
export type ImageGenerationTarget =
  { source: 'workflow'; workflowId: Id } | { source: 'openai'; modelRef: ModelRef; size?: string };
export interface ImageModelOptions {
  timeoutMs?: number;
  sizes?: string[];
  supportsReferences?: boolean;
  maxReferences?: number;
  /** 同一图片接口同时执行的最大任务数，缺省为 1。 */
  maxConcurrency?: number;
}
export type Mode = 'T2VA' | 'I2VA' | 'FL2VA' | 'L2VA' | 'Reference';
export type VideoGenerationTarget =
  { source: 'workflow'; workflowId: Id } | { source: 'openai'; modelRef: ModelRef };
export interface VideoModelOptions {
  protocol?: 'openai-videos';
  modes?: Mode[];
  sizes?: string[];
  durationOptions?: number[];
  timeoutMs?: number;
}
export interface VideoGenerationSettings {
  videoGeneration?: VideoGenerationTarget;
  videoGenerationByMode?: Partial<Record<Mode, VideoGenerationTarget>>;
  /** 旧版工作流绑定继续读取，用户主动更换方案后再使用统一目标。 */
  videoWorkflowId?: Id;
  videoWorkflowIdsByMode?: Partial<Record<Mode, Id>>;
}
export interface Project extends Entity, VideoGenerationSettings {
  name: string;
  description: string;
  style: string;
  defaultSpec: VideoSpec;
  ratioLocked: boolean;
  defaultModelRef?: ModelRef;
  mode?: Mode;
  imageWorkflowId?: Id;
  imageGeneration?: ImageGenerationTarget;
  /** 旧版项目资产模板默认值，自 ADR-0003 起不再读取，保留旧记录。 */
  assetTemplateDefaults?: Partial<Record<AssetTemplateAssetType, AssetTemplateSelection>>;
  /** 新建视频默认使用的创作方案；视频创建后固定所选版本，修改这里只影响之后新建的视频。 */
  creativeSchemeId?: string;
  /** 项目的制作方式，新建项目时选定、之后不可改；旧项目没有该字段，按故事创作处理。 */
  productionMode?: ProjectProductionMode;
  /** 封面系列模板：各集封面共用的固定文字、样式、布局与画面风格。 */
  coverTemplate?: CoverTemplate;
}
export interface Video extends Entity, VideoGenerationSettings {
  visualStyle?: VideoVisualStyle;
  deletedAt?: string;
  projectId: Id;
  title: string;
  brief: string;
  spec: VideoSpec;
  stageStates: Partial<Record<Stage, StageStatus>>;
  productionMode?: ProductionMode;
  continuous?: ContinuousSettings;
  /** 使用的创作方案（内置默认提示词的一套选择，见 ADR-0003）。 */
  creativeSchemeId?: string;
  /** 本集封面：画面描述、标题、布局、底图与采用的渲染结果。 */
  cover?: VideoCover;
}
export interface Shot extends Entity {
  videoId: Id;
  order: number;
  description: string;
  motionIntent: string;
}
export interface PromptPair {
  zh: string;
  en: string;
  submitLanguage: Language;
  syncState: 'synced' | 'outdated';
  /** 两步方式第一步写出的中文描述，作为适配器改写的来源；可自由编辑。 */
  description?: string;
}
export interface AssetRef {
  assetVersionId: Id;
  role: string;
  slot: number;
  /** 关键帧所属的镜头序号（从 0 起）；只有分镜关键帧有。 */
  shotIndex?: number;
  /** 音色引用（role 为 voice）对应的角色素材，用于写出 <Audio N> 属于哪个 <Subject N>。 */
  speakerAssetId?: Id;
}
export interface Segment extends Entity {
  continuousPlanned?: boolean;
  planSource?: {
    autoContinue?: boolean;
    boardShotId?: string;
    boardSignature?: string;
    /** 缺省为 v1 旧签名；v2 见 storyboard/plan-source。 */
    boardSignatureVersion?: number;
    stageId: string;
    shotIndex: number;
    partIndex: number;
    partCount: number;
  };
  generationMode?: Mode;
  promptsForMode?: Mode;
  videoId: Id;
  shotId: Id;
  order: number;
  title: string;
  description: string;
  prompts: PromptPair;
  references: AssetRef[];
  plannedSeconds: number;
  active: boolean;
  adoptedResultId?: Id;
  dependsOn?: Id;
  confirmedRevision?: number;
  continuationSource?: FrameSource;
  adoptedSelection?: ClipSelection;
  candidateSelection?: ClipSelection;
  continuityState?: 'draft' | 'confirmed' | 'needs_review';
  /**
   * 本段对角色默认音色的修改：键为角色素材 id，值为改用的音色素材 id，或 'none' 表示本段不带音色。
   * 没有键的角色沿用默认音色；带入结果在显示和提交时实时推导，不写回段落。
   */
  voiceOverrides?: Record<Id, Id | 'none'>;
  /** 最近一次适配提示词时的音色签名；与当前推导不一致时提示重新适配。 */
  promptsVoiceSignature?: string;
}
export interface Asset extends Entity {
  deletedAt?: string;
  videoId?: Id;
  originVideoId?: Id;
  sourceAssetVersionId?: Id;
  adoptedVersionId?: Id;
  projectId: Id;
  type: 'character' | 'scene' | 'prop' | 'other' | 'frame' | 'voice' | 'bgm' | 'sfx';
  name: string;
  /** 角色内容字段；场景、道具及镜头画面使用 description。 */
  brief?: string;
  description?: string;
  /**
   * 角色特点：参考图表达不了的身份年龄、身高参照、性格、声音和习惯动作。
   * 只有角色有；生成视频时代替外貌描述交给视频模型，不影响出图，所以不走草稿与采纳。
   */
  traits?: string;
  prompt: string;
  /** 美术设定与图片提示词独立保存，编辑其中一项不覆盖另一项。 */
  design?: string;
  templateSelections?: AssetTemplateSelection;
  /** 完整提示词对应的画面描述签名，用于判断描述编辑后是否需要重新组装。 */
  promptDesignRevision?: string;
  referenceImages?: ReferenceImage[];
  /** 音色素材：参考音频的逐字文本，可不填。音色描述复用 description。 */
  voiceTranscript?: string;
  /** 音色素材：语言代码，例如 zh、en。 */
  voiceLanguage?: string;
  /** 角色的默认音色（音色素材 id）；提交时取该音色当前采用的版本，换音色版本不影响角色版本。 */
  defaultVoiceAssetId?: Id;
  /** 角色、场景、道具作为参考图时的默认参考方式与保留说明；不影响出图，直接保存。 */
  defaultReferenceRetention?: import('./reference-retention').ReferenceRetention;
}
export type AssetEditableContent = Pick<
  Asset,
  | 'name'
  | 'type'
  | 'brief'
  | 'description'
  | 'design'
  | 'prompt'
  | 'promptDesignRevision'
  | 'templateSelections'
  | 'referenceImages'
>;
export interface AssetDraft extends Entity {
  assetId: Id;
  projectId: Id;
  content: AssetEditableContent;
}
export interface AssetVersion extends Entity {
  assetId: Id;
  projectId: Id;
  fileId: Id;
  sourceJobId?: Id;
  sourceResultId?: Id;
  sourceFrame?: 'last';
  sourceFramePoint?: FramePoint;
  contentSnapshot?: AssetEditableContent;
  /** 音色版本从来源音频或视频截取的区间（秒）。 */
  sourceRange?: { startSeconds: number; endSeconds: number };
  /** 音色版本的音频时长（秒）。 */
  durationSeconds?: number;
}
export interface ReferenceImage extends Entity {
  projectId: Id;
  fileId: Id;
  name: string;
}
/** 视频制作记录的 SQLite kind；沿用历史键名，避免已有制作和任务快照断开关联。 */
export const VIDEO_RECORD_KIND = 'h3_video_archive';
export interface MediaOwner {
  projectId?: string;
  videoId?: string;
  assetType?: string;
  tool?: string;
  productionId?: string;
  category?: string;
}
export interface MediaFile extends Entity {
  /** 媒体的原始归属，跨视频引用不会改变实际存储位置。 */
  owner?: MediaOwner;
  root: string;
  relativePath: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
}
export interface HeaderConfig {
  name: string;
  value: string;
  enabled: boolean;
  sensitive?: boolean;
}
export interface Provider extends Entity {
  apiType?: 'chat-completions' | 'responses';
  name: string;
  baseUrl: string;
  apiKey: string;
  headers: HeaderConfig[];
  enabled: boolean;
  models: ModelConfig[];
}
export type ModelCapability = 'text' | 'image' | 'video' | 'speech';
export interface ModelConfig {
  capabilities?: ModelCapability[];
  /** 旧模型未标记用途时仍按文字模型处理。 */
  kind?: 'text' | 'image';
  imageOptions?: ImageModelOptions;
  videoOptions?: VideoModelOptions;
  id: Id;
  name: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
  tokenLimitField?: 'max_tokens' | 'max_completion_tokens';
  timeoutMs: number;
}
export interface ComfyService extends Entity {
  deletedAt?: string;
  cloud?: import('../features/cloud/types').CloudBinding;
  /** 由云 GPU 的 RunningHub 设置创建：任务改走 RunningHub 任务接口，不在 ComfyUI 设置中编辑。 */
  runningHub?: boolean;
  colab?: { accountId: string; workspaceId: string };
  name: string;
  baseUrl: string;
  headers: HeaderConfig[];
  enabled: boolean;
}
export interface ApiNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title?: string };
}
export type ApiWorkflow = Record<string, ApiNode>;
export interface Mapping {
  source: string;
  nodeId: string;
  input: string;
  required?: boolean;
  transform?: 'identity' | 'secondsToFrames' | 'aspectRatioMap' | 'resolutionMap';
  aspectRatioValues?: { ratio: string; value: string | number }[];
  /** 分辨率映射：档位 → 工作流实际接收的值（如 megapixels）；表里没有的档位表示此工作流不支持。 */
  resolutionValues?: { resolution: VideoResolution; value: string | number }[];
  referenceIndex?: number;
  multiplier?: number;
  offset?: number;
  defaultValue?: unknown;
}
/**
 * 可变数组绑定：一个统一列表参数写入消费节点上按序号增长的一组输入。
 * 编译时按实际数量复制加载节点模板并依次连线，导出时留下的槽位全部清除。
 */
export interface ListBinding {
  source: string;
  mediaKind: 'image' | 'audio' | 'video';
  /** 消费节点，例如 MiniMaxH3ReferenceToVideo。 */
  nodeId: string;
  /** 槽位输入名，{n} 为序号，例如 ref_images.ref_image_{n}。 */
  inputPattern: string;
  /** 第一个槽位的序号，常见为 0 或 1。 */
  startIndex: number;
  /** 作为模板复制的加载节点及其文件名输入。 */
  loader: { nodeId: string; input: string };
  required?: boolean;
}
export type AudioWorkflowRole = 'speech' | 'music';

/** 音频工作流的用途与能力声明，用于音乐制作页与语音生成页自动适配界面控件。 */
export interface AudioWorkflowCapabilities {
  role?: AudioWorkflowRole;
  supportsInstrumental?: boolean;
  supportsLyrics?: boolean;
  supportsDuration?: boolean;
  supportsNegativePrompt?: boolean;
  supportsSeed?: boolean;
  /** 纯音乐模式下传给 lyrics 绑定的占位标记（如 ACE-Step 的 [instrumental]）；留空表示传空字符串。 */
  instrumentalLyrics?: string;
}

export type ExposedParamType = 'number' | 'text' | 'boolean' | 'select';

/** 工作流自定义暴露给界面「高级参数」的可调节点输入（如 BPM、调式、步数、CFG 等）。 */
export interface ExposedWorkflowParam {
  id: string;
  label: string;
  nodeId: string;
  input: string;
  type: ExposedParamType;
  defaultValue?: string | number | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  hint?: string;
}

export interface Workflow extends Entity {
  name: string;
  serviceId?: Id;
  outputType: 'image' | 'video' | 'audio';
  /** 仅音频工作流使用：声明是语音还是音乐，以及是否支持歌词、时长等能力。 */
  audioCapabilities?: AudioWorkflowCapabilities;
  /** 自定义暴露给界面高级参数区的节点输入。 */
  exposedParams?: ExposedWorkflowParam[];
  modes: Mode[];
  template: ApiWorkflow;
  /** 普通 JSON 的原始画布只用于显示布局；执行和参数修改以 template 为准。 */
  sourceCanvas?: import('../features/workflows/canvas-workflow').CanvasWorkflow;
  mappings: Mapping[];
  listBindings?: ListBinding[];
  modelDependencies?: import('../features/workflows/model-dependencies').ModelDependency[];
  outputNodes: string[];
  maxSeconds: number;
  minSeconds?: number;
  durationOptions: number[];
  maxReferences: number;
  widthMultiple?: number;
  heightMultiple?: number;
  continuation: boolean;
  enabled: boolean;
  /** 视频提示词写法（内置模型适配编号）；未指定时按节点类型识别，见 adapter-templates。 */
  promptAdapterId?: string;
  /** 从 RunningHub 获取的工作流编号；在 RunningHub 执行时提交到这个工作流。 */
  runningHubWorkflowId?: string;
}
export type JobStatus =
  | 'waiting_instance'
  | 'waiting_service'
  | 'created'
  | 'uploading'
  | 'submitting'
  | 'queued'
  | 'running'
  | 'downloading'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'interrupted';
export interface GenerationSnapshot {
  /** 独立工具的原始输入与实际使用文件，不依赖项目、分镜或素材版本。 */
  tool?: import('../features/h3-tool/types').ToolSnapshot;
  assetContent?: AssetEditableContent;
  videoApi?: {
    providerId: Id;
    providerName: string;
    baseUrl: string;
    modelId: Id;
    model: string;
    modelName: string;
    size: string;
    timeoutMs: number;
    protocol: 'openai-videos';
  };
  imageApi?: {
    providerId: Id;
    providerName: string;
    baseUrl: string;
    modelId?: Id;
    model: string;
    modelName: string;
    size: string;
    timeoutMs: number;
    supportsReferences: boolean;
    maxReferences: number;
  };
  execution?: {
    provider: 'xiangong' | 'runninghub' | 'comfyui' | 'openai' | 'colab';
    serviceName: string;
    baseUrl: string;
    accountId?: string;
    instanceId?: string;
    workspaceId?: string;
  };
  mode?: Mode;
  workflow?: Workflow;
  serviceId?: Id;
  videoSpec: VideoSpec;
  prompt: string;
  prompts: PromptPair;
  description: string;
  references: AssetRef[];
  referenceImageIds?: Id[];
  plannedSeconds: number;
  seed: number;
  parameters?: Record<string, unknown>;
  dependencyResultId?: Id;
  continuationSource?: FrameSource;
  firstSource?: import('../features/continuous/types').FirstSource;
  /** 提交时带入的角色音色（Reference 且工作流接收音频）；重试与恢复以此为准，不重新推导。 */
  voices?: import('./segment-voices').SegmentVoice[];
}
export interface PreparedJobMedia {
  /** 上传目标标识：Colab 为运行时，其余为服务和地址。 */
  target: string;
  names: string[];
  audioNames: string[];
  uploadedAt: string;
}
export interface Job extends Entity {
  /** 只停止本地跟进，不代表远端取消；云资源保护仍依据原始 status。 */
  followUpStoppedAt?: string;
  cancelRequested?: boolean;
  resultRecoveryNeeded?: boolean;
  resourceStartedAt?: string;
  colabRuntimeId?: string;
  preparationDetail?: string;
  /** 云实例启动超时的起算时间；排队等 GPU 期间不断后移，缺省按 resourceStartedAt。 */
  startTimeoutFrom?: string;
  /** 平台繁忙时下一次重新提交的时间；之前同一服务的任务都保持等待。 */
  nextAttemptAt?: string;
  /** 排队期间预先上传的素材文件名；只在同一上传目标且未过期时复用。 */
  preparedMedia?: PreparedJobMedia;
  videoId?: Id;
  segmentId?: Id;
  assetId?: Id;
  projectId: Id;
  status: JobStatus;
  snapshot: GenerationSnapshot;
  remotePromptId?: string;
  correlationId: string;
  error?: string;
  progress?: number;
  sourceRevision: number;
  resultIds: Id[];
}

/** 抽屉使用统一摘要，不把图片创作记录伪装成 Job，也不暴露完整生成请求。 */
export interface GenerationTaskSummary {
  preparationDetail?: string;
  id: Id;
  source: 'job' | 'image-creation';
  /** 生成的是图片还是视频，任务列表据此显示图标。 */
  mediaType: 'image' | 'video' | 'audio';
  status: JobStatus;
  followUpStoppedAt?: string;
  projectId: Id;
  projectName: string;
  targetName: string;
  videoName?: string;
  modelName: string;
  serviceName: string;
  createdAt: string;
  updatedAt: string;
  remotePromptId?: string;
  error?: string;
}
export interface MediaInfo {
  width: number;
  height: number;
  durationSeconds: number;
  fps: number;
  videoCodec: string;
  hasAudio: boolean;
  audioCodec?: string;
  startSeconds?: number;
  audioStartSeconds?: number;
}
export interface GenerationResult extends Entity {
  jobId: Id;
  videoId?: Id;
  segmentId?: Id;
  assetId?: Id;
  projectId: Id;
  fileId: Id;
  remoteOutput?: string;
  thumbnailId?: Id;
  info?: MediaInfo;
}
export interface StageRevision extends Entity {
  videoId: Id;
  stage: Stage;
  content: unknown;
  status: StageStatus;
  dependencyIds: Id[];
}
export interface SeamConfirmation extends Entity {
  videoId: Id;
  previousSegmentId: Id;
  nextSegmentId: Id;
  source: FrameSource;
  previous: ClipSelection;
  next: ClipSelection;
}
export interface CompositionItem {
  shotId: Id;
  segmentId: Id;
  resultId: Id;
  inUs: number;
  outUs: number;
  seamId?: Id;
  seamRevision?: number;
}
export interface Composition extends Entity {
  videoId: Id;
  resultIds: Id[];
  fileId?: Id;
  status: JobStatus;
  confirmed: boolean;
  error?: string;
  info?: MediaInfo;
  items?: CompositionItem[];
  purpose?: 'preview' | 'export';
  sourceSignature?: string;
  specSnapshot?: VideoSpec;
  outdated?: boolean;
}
export interface Workspace {
  progress?: { complete: boolean; stage: Stage; completedStages: Stage[] };
  project: Project;
  video: Video;
  segments: Segment[];
  shots: Shot[];
  assets: Asset[];
  assetVersions: AssetVersion[];
  results: GenerationResult[];
  stages: StageRevision[];
  jobs: Job[];
  compositions: Composition[];
  seams?: SeamConfirmation[];
}
export interface Settings {
  pluginSources?: string[];
  registeredModels?: import('./colab-library').CatalogModel[];
  imageGenerationDefaults?: ImageGenerationTarget;
  stylePresets?: StylePreset[];
  cloudConnections?: Record<
    string,
    { accountName: string; instanceId: string; gpuModel?: string; status?: string }
  >;
  inspections?: import('../features/workflows/inspection').WorkflowInspection[];
  activeComfyServiceId?: Id;
  generationDefaults?: VideoGenerationSettings;
  speechWorkflowId?: string;
  providers: Provider[];
  services: ComfyService[];
  workflows: Workflow[];
  defaultModelRef?: ModelRef;
  mediaRoot: string;
  /** H3 写法是否交给 LLM 改写；关闭时按固定规则把分镜排成 H3 格式。默认使用 LLM。 */
  h3UseLlm: boolean;
  /** H3 写法最终提示词的编写语言：双语，或只写中文、只写英文。默认双语；其他提示词始终双语。 */
  promptLanguage: import('./prompt-language').PromptLanguage;
}
export interface AppError {
  code: string;
  message: string;
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };
export class StudioError extends Error {
  constructor(
    public code: string,
    message = code,
  ) {
    super(message);
    this.name = 'StudioError';
  }
}
export function assert(condition: unknown, code: string, message?: string): asserts condition {
  if (!condition) throw new StudioError(code, message);
}
