/**
 * 外部 agent（通过 MCP）读取工具箱信息的业务规则。
 *
 * 这里只读：返回生图、生视频的可用参数，提示词写法规则，以及历史记录摘要。
 * 不提交生成任务，也不修改界面草稿；生成始终由用户在界面上确认。
 */
import { z } from 'zod';
import { assert, type Mode } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { isMusicWorkflow, resolveAudioCapabilities } from '../workflows/audio-capabilities';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import type { SettingsService } from '../settings/service';
import type { H3ToolService } from '../h3-tool/service';
import { H3_FORMATS } from '../prompts/h3-catalog';
import { adapterTemplatePath } from '../prompts/adapter-templates';
import { effectiveTemplate } from '../prompts/overrides';
import {
  H3_TOOL_ASPECT_RATIOS,
  H3_TOOL_REFERENCE_LIMITS,
  H3_TOOL_SECONDS,
  resolveH3Workflow,
  toolResolutions,
} from '../h3-tool/rules';
import { H3_TOOL_MAX_SHOTS } from '../h3-tool/schema';
import { H3_TOOL_MODES, type ToolHistoryItem } from '../h3-tool/types';
import { IMAGE_TOOL_RATIOS, IMAGE_TOOL_RESOLUTIONS } from '../h3-tool/image-options';

const VIDEO_MODES = ['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference'] as const;

const promptGuideInputSchema = z.object({
  target: z.enum(['image', ...VIDEO_MODES]),
});

const historyInputSchema = z.object({
  kind: z.enum(['image', 'video', 'music']),
  limit: z.number().int().min(1).max(20).optional(),
  offset: z.number().int().min(0).optional(),
});

const generateMusicInputSchema = z.object({
  prompt: z.string().trim().min(1, '请填写音乐风格或画面氛围描述。').max(4000),
  mode: z.enum(['instrumental', 'vocal']).optional(),
  title: z.string().trim().max(100).optional(),
  lyrics: z.string().max(20_000).optional(),
  negativePrompt: z.string().max(4000).optional(),
  durationSeconds: z.number().min(5).max(300).optional(),
  seed: z.number().int().min(-1).max(2147483647).optional(),
  workflowId: z.string().uuid().optional(),
  extraParams: z
    .record(z.string().min(1), z.union([z.string().max(4000), z.number().finite(), z.boolean()]))
    .optional(),
});

const manageMusicHistoryInputSchema = z.object({
  action: z.enum(['rename', 'delete']),
  jobId: z.string().uuid(),
  title: z.string().trim().max(100).optional(),
});

/** 参考素材在提交给 H3 时的标签写法，与 references.ts 中 toolReferences 的编号规则一致。 */
const VIDEO_REFERENCE_CONVENTION =
  '参考素材按导入顺序分别编号：图片为 <Picture 1>、<Picture 2>…，视频为 <Video 1>…，音频为 <Audio 1>…。' +
  '提示词中用这些标签指代对应素材，只能引用实际提供的编号。';

const SHOT_TIMELINE_RULES =
  `可选的逐镜头描述 shots：每项包含 start、end（秒）和 text；从 0 秒开始、首尾相接，最后一镜结束于总时长；` +
  `最多 ${H3_TOOL_MAX_SHOTS} 个镜头。提交时程序会把它排成“镜头时间线”接在主提示词之后。`;

export class AgentToolboxService {
  constructor(
    private db: StudioDb,
    private settings: SettingsService,
    private h3Tool: H3ToolService,
  ) {}

  /** 工具箱当前可用的生成参数；视频模式按已配置的 H3 工作流给出实际可选的时长和分辨率。 */
  capabilities() {
    const settings = this.settings.list();
    const videoModes = H3_TOOL_MODES.map((entry) => {
      const workflow = resolveH3Workflow(settings, entry.mode);
      // 未配置工作流时不给时长和分辨率，避免 agent 按通用上限给出界面无法提交的参数。
      const seconds = workflow
        ? {
            min: Math.max(H3_TOOL_SECONDS.min, workflow.minSeconds ?? H3_TOOL_SECONDS.min),
            max: Math.min(H3_TOOL_SECONDS.max, workflow.maxSeconds),
            options: workflow.durationOptions,
          }
        : undefined;
      return {
        mode: entry.mode,
        label: entry.label,
        description: entry.description,
        configured: Boolean(workflow),
        seconds,
        resolutions: workflow ? toolResolutions(workflow) : [],
      };
    });
    return {
      image: {
        modes: [
          { mode: 'text', label: '文生图', description: '只用文字描述生成图片' },
          { mode: 'reference', label: '参考图生图', description: '按参考图片生成，至少一张参考图' },
        ],
        aspectRatios: [...IMAGE_TOOL_RATIOS],
        resolutions: [...IMAGE_TOOL_RESOLUTIONS],
      },
      video: {
        modes: videoModes,
        aspectRatios: [...H3_TOOL_ASPECT_RATIOS],
        referenceLimits: { ...H3_TOOL_REFERENCE_LIMITS },
        maxShots: H3_TOOL_MAX_SHOTS,
      },
      music: {
        workflows: settings.workflows.filter(isMusicWorkflow).map((workflow) => ({
          id: workflow.id,
          name: workflow.name,
          capabilities: resolveAudioCapabilities(workflow),
          maxSeconds: workflow.maxSeconds,
          exposedParams: workflow.exposedParams ?? [],
        })),
      },
    };
  }

  /** 给 agent 的提示词写法规则：图片直接交给图片模型；视频给出模式要求、H3 结构和当前生效的改写模板。 */
  promptGuide(rawInput: { target: string }) {
    const { target } = promptGuideInputSchema.parse(rawInput);
    if (target === 'image') {
      return {
        target,
        submission: '提示词原样发送给图片模型，应用不会改写或翻译。',
        references:
          '参考图生图时，参考图按导入顺序依次为图1、图2…，可在提示词中按这个顺序说明每张图的用途。',
        advice: [
          '先写主体与动作，再写场景、构图与景别，最后写光线、色调与画风。',
          '需要保持一致的外观（角色、服装、道具）写成具体可见的特征，不写抽象评价。',
        ],
      };
    }
    const mode: Mode = target;
    const template = effectiveTemplate(this.db, adapterTemplatePath(BUILTIN_ADAPTER_IDS.h3, mode));
    return {
      target: mode,
      modeRequirements: MODE_REQUIREMENTS[mode],
      h3Format: H3_FORMATS[mode],
      references: mode === 'T2VA' ? '文生视频不使用任何参考素材。' : VIDEO_REFERENCE_CONVENTION,
      shotTimeline: SHOT_TIMELINE_RULES,
      submission: {
        autoRewriteOff: '关闭“自动整理”时，提示词和镜头时间线原样提交给 H3。',
        autoRewriteOn: '开启“自动整理”时，应用先用下面的改写模板把描述整理成英文 H3 格式再提交。',
      },
      rewriteTemplate: {
        path: template.path,
        customized: template.customized,
        systemPrompt: template.pair.systemPrompt,
        taskPrompt: template.pair.taskPrompt,
      },
    };
  }

  /** 工具箱历史的精简摘要：提示词、参数、状态和结果文件编号，不返回完整生成快照。 */
  history(rawInput: { kind: 'image' | 'video' | 'music'; limit?: number; offset?: number }) {
    const input = historyInputSchema.parse(rawInput);
    const kind =
      input.kind === 'image' ? 'h3-image' : input.kind === 'music' ? 'music' : 'h3-video';
    const page = this.h3Tool.list({
      kind,
      limit: input.limit ?? 5,
      offset: input.offset ?? 0,
    });
    return {
      total: page.total,
      items: page.items.map(summarizeHistoryItem),
    };
  }

  /** 提交 ComfyUI 音乐生成任务；自动按所选工作流能力补齐纯音乐占位歌词与暴露参数。 */
  generateMusic(rawInput: unknown) {
    const input = generateMusicInputSchema.parse(rawInput);
    const settings = this.settings.list();
    const musicWorkflows = settings.workflows.filter(isMusicWorkflow);
    const workflow = input.workflowId
      ? musicWorkflows.find((item) => item.id === input.workflowId)
      : (musicWorkflows.find((item) => item.audioCapabilities?.role === 'music') ??
        musicWorkflows.find((item) => item.id !== settings.speechWorkflowId) ??
        musicWorkflows[0]);
    assert(
      workflow,
      'WORKFLOW_NOT_CONFIGURED',
      '请先在「ComfyUI 工作流」中启用音乐音频工作流，或通过 toolbox_capabilities 确认可用的 workflowId。',
    );
    const capabilities = resolveAudioCapabilities(workflow);
    const mode = input.mode ?? (input.lyrics ? 'vocal' : 'instrumental');
    const lyrics =
      input.lyrics !== undefined
        ? input.lyrics
        : mode === 'instrumental' && capabilities.supportsLyrics
          ? capabilities.instrumentalLyrics || undefined
          : undefined;
    const job = this.h3Tool.generateMusic({
      prompt: input.prompt,
      title: input.title,
      lyrics,
      negativePrompt: capabilities.supportsNegativePrompt ? input.negativePrompt : undefined,
      durationSeconds: capabilities.supportsDuration ? input.durationSeconds : undefined,
      seed: capabilities.supportsSeed ? input.seed : -1,
      workflowId: workflow.id,
      extraParams: input.extraParams,
    });
    return {
      jobId: job.id,
      status: job.status,
      workflowId: workflow.id,
      workflowName: workflow.name,
      title: job.snapshot.tool?.title ?? null,
    };
  }

  /** 重命名或删除工具箱音乐生成历史。 */
  async manageMusicHistory(rawInput: unknown) {
    const input = manageMusicHistoryInputSchema.parse(rawInput);
    if (input.action === 'delete') {
      await this.h3Tool.remove({ jobId: input.jobId });
      return { action: 'delete' as const, jobId: input.jobId, removed: true };
    }
    const updated = this.h3Tool.rename({ jobId: input.jobId, title: input.title ?? '' });
    return {
      action: 'rename' as const,
      jobId: updated.id,
      title: updated.snapshot.tool?.title ?? null,
    };
  }
}

function summarizeHistoryItem(job: ToolHistoryItem) {
  const tool = job.snapshot.tool;
  const isImage = tool?.kind === 'h3-image';
  const isMusic = tool?.kind === 'music';
  if (isMusic) {
    return {
      jobId: job.id,
      createdAt: job.createdAt,
      status: job.status,
      progress: job.progress,
      error: job.error,
      title: tool.title ?? null,
      workflowId: job.snapshot.workflow?.id,
      workflowName: job.snapshot.workflow?.name,
      prompt: tool.input.prompt,
      lyrics: tool.musicOptions?.lyrics,
      negativePrompt: tool.musicOptions?.negativePrompt,
      durationSeconds: job.snapshot.plannedSeconds,
      extraParams: tool.extraParams,
      results: job.results.map((result) => ({
        resultId: result.id,
        fileId: result.fileId,
        durationSeconds: result.info?.durationSeconds,
      })),
    };
  }
  return {
    jobId: job.id,
    createdAt: job.createdAt,
    status: job.status,
    progress: job.progress,
    error: job.error,
    prompt: tool?.input.prompt ?? '',
    // 开启自动整理时，实际提交的是改写后的英文提示词。
    submittedPrompt: job.snapshot.prompt,
    mode: isImage ? (tool.media.length ? 'reference' : 'text') : tool?.input.mode,
    aspectRatio: tool?.imageOptions?.aspectRatio ?? tool?.input.aspectRatio,
    resolution: tool?.imageOptions?.resolution ?? tool?.input.resolution,
    seconds: isImage ? undefined : tool?.input.seconds,
    shots: isImage ? undefined : tool?.input.shots,
    references: tool?.media.map((media) => ({ name: media.name, kind: media.kind })) ?? [],
    results: job.results.map((result) => ({ resultId: result.id, fileId: result.fileId })),
  };
}
