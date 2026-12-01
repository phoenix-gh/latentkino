import type { AudioWorkflowCapabilities, AudioWorkflowRole, Workflow } from '../../shared/domain';

export const DEFAULT_INSTRUMENTAL_LYRICS = '[instrumental]';

export interface ResolvedAudioCapabilities {
  role?: AudioWorkflowRole;
  supportsInstrumental: boolean;
  supportsLyrics: boolean;
  supportsDuration: boolean;
  supportsNegativePrompt: boolean;
  supportsSeed: boolean;
  instrumentalLyrics: string;
}

type AudioWorkflowLike = Pick<
  Workflow,
  'outputType' | 'mappings' | 'audioCapabilities' | 'enabled'
>;

function hasBoundSource(mappings: Pick<Workflow, 'mappings'>['mappings'], source: string): boolean {
  return mappings.some((mapping) => mapping.source === source && mapping.nodeId && mapping.input);
}

/**
 * 解析音频工作流的生效能力：优先使用工作流上显式勾选的配置，
 * 未配置时根据参数映射（mappings）自动推断，兼容旧音频工作流。
 */
export function resolveAudioCapabilities(
  workflow: Pick<Workflow, 'mappings' | 'audioCapabilities'>,
): ResolvedAudioCapabilities {
  const configured = workflow.audioCapabilities;
  const supportsLyrics = configured?.supportsLyrics ?? hasBoundSource(workflow.mappings, 'lyrics');
  const supportsInstrumental = configured?.supportsInstrumental ?? true;
  const supportsDuration =
    configured?.supportsDuration ?? hasBoundSource(workflow.mappings, 'durationSeconds');
  const supportsNegativePrompt =
    configured?.supportsNegativePrompt ?? hasBoundSource(workflow.mappings, 'negativePrompt');
  const supportsSeed = configured?.supportsSeed ?? hasBoundSource(workflow.mappings, 'seed');
  const instrumentalLyrics =
    configured?.instrumentalLyrics !== undefined
      ? configured.instrumentalLyrics.trim()
      : DEFAULT_INSTRUMENTAL_LYRICS;

  return {
    role: configured?.role,
    supportsInstrumental,
    supportsLyrics,
    supportsDuration,
    supportsNegativePrompt,
    supportsSeed,
    instrumentalLyrics,
  };
}

/** 保存工作流前整理音频能力对象；非音频工作流或全为空时返回 undefined。 */
export function normalizeAudioCapabilities(
  outputType: Workflow['outputType'],
  input: AudioWorkflowCapabilities | undefined,
): AudioWorkflowCapabilities | undefined {
  if (outputType !== 'audio' || !input) return undefined;
  const next: AudioWorkflowCapabilities = {};
  if (input.role === 'speech' || input.role === 'music') next.role = input.role;
  if (typeof input.supportsInstrumental === 'boolean') {
    next.supportsInstrumental = input.supportsInstrumental;
  }
  if (typeof input.supportsLyrics === 'boolean') {
    next.supportsLyrics = input.supportsLyrics;
  }
  if (typeof input.supportsDuration === 'boolean') {
    next.supportsDuration = input.supportsDuration;
  }
  if (typeof input.supportsNegativePrompt === 'boolean') {
    next.supportsNegativePrompt = input.supportsNegativePrompt;
  }
  if (typeof input.supportsSeed === 'boolean') {
    next.supportsSeed = input.supportsSeed;
  }
  if (typeof input.instrumentalLyrics === 'string') {
    next.instrumentalLyrics = input.instrumentalLyrics.trim();
  }
  return Object.keys(next).length ? next : undefined;
}

/** 音乐制作页可选的音频工作流（排除显式标记为语音的工作流）。 */
export function isMusicWorkflow(workflow: AudioWorkflowLike): boolean {
  return (
    workflow.enabled &&
    workflow.outputType === 'audio' &&
    workflow.audioCapabilities?.role !== 'speech'
  );
}

/** 语音生成页可选的音频工作流（排除显式标记为音乐的工作流）。 */
export function isSpeechWorkflow(workflow: AudioWorkflowLike): boolean {
  return (
    workflow.enabled &&
    workflow.outputType === 'audio' &&
    workflow.audioCapabilities?.role !== 'music'
  );
}
