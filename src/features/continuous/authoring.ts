import { resolveVisualStyle } from '../../shared/visual-style';
import { selectImageGenerationTarget } from '../../shared/image-generation';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { randomUUID } from 'node:crypto';
import {
  parseContinuousPlan,
  applyContinuousPlan,
  assertPlanEditable,
  planFingerprint,
} from './planning';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Segment,
  type Asset,
  type AssetVersion,
  type Video,
  type Workflow,
  type VideoGenerationTarget,
} from '../../shared/domain';
import type { ProjectService } from '../projects/service';
import type { SettingsService } from '../settings/service';
import type { AssetService } from '../assets/service';
import type { LlmClient } from '../authoring/llm-client';
import { attachVisionInputs } from '../authoring/vision-inputs';
import { mergeWrittenPrompts, parseGeneratedPrompts } from '../authoring/parse-prompts';
import { resolveVideoRequest, resolveVideoValues } from '../prompts/request-resolver';
import type { PromptOperation } from '../prompts/preset-types';
import type { PromptPairTemplate } from '../prompts/catalog';
import { assertRunStep, buildRewriteRequest } from '../prompts/adapter-runtime';
import { H3_FORMATS } from '../prompts/h3-catalog';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import type { PromptRunStep } from '../../shared/prompt-adapter';
export interface ContinuousAuthoringInput {
  videoId: string;
  operation: PromptOperation;
  segmentId?: string;
  workflowId?: string;
  videoGeneration?: VideoGenerationTarget;
  templateOverride?: PromptPairTemplate;
  /** 仅首段 / 续接使用：写中文描述（默认）或按工作流对应的写法适配为最终提示词。 */
  step?: PromptRunStep;
}
export class ContinuousAuthoringService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private settings: SettingsService,
    private llm: LlmClient,
    private assets: AssetService,
    private validateSource?: (s: Segment) => void,
  ) {}
  private contextData(input: ContinuousAuthoringInput) {
    const workspace = this.projects.workspace(input.videoId);
    assert(workspace.video.productionMode === 'continuous', 'INVALID_MODE');
    assert(
      [
        'continuous:plan',
        'continuous:idea',
        'continuous:image',
        'continuous:first',
        'continuous:continue',
        'translate',
      ].includes(input.operation),
      'INVALID_TEMPLATE',
    );
    const selectedSegment = input.segmentId
      ? workspace.segments.find((selectedSegment) => selectedSegment.id === input.segmentId)
      : workspace.segments[0];
    assert(selectedSegment, 'NOT_FOUND');
    const isPlan = input.operation === 'continuous:plan';
    if (isPlan) assertPlanEditable(workspace);
    const isVideo = ['continuous:first', 'continuous:continue'].includes(input.operation);
    const mode = isPlan
      ? (workspace.video.continuous?.firstMode ?? 'T2VA')
      : isVideo
        ? (selectedSegment.generationMode ?? workspace.video.continuous?.firstMode ?? 'T2VA')
        : undefined;
    if (isVideo)
      assert(
        mode === 'T2VA' || mode === 'I2VA',
        'INVALID_MODE',
        '持续镜头当前支持文生首段或首帧图生。',
      );
    if (input.operation === 'continuous:first')
      assert(
        selectedSegment.order === 0 && !selectedSegment.continuationSource,
        'INVALID_OPERATION',
        '首段与续接使用各自的模板环节。',
      );
    if (input.operation === 'continuous:continue') {
      assert(selectedSegment.continuationSource, 'SOURCE_REQUIRED');
      assert(this.validateSource, 'SOURCE_REQUIRED');
      this.validateSource(selectedSegment);
    }
    const imageTarget =
      input.operation === 'continuous:image'
        ? selectImageGenerationTarget(workspace.project, this.settings.list())
        : undefined;
    const videoSettings =
      isVideo || isPlan
        ? resolveStoredVideoSettings(
            this.db,
            workspace.video,
            workspace.project,
            input.videoGeneration ?? input.workflowId,
            mode,
          )
        : undefined;
    const generation = videoSettings?.resolvedTarget;
    const continuationSettings = isPlan
      ? resolveStoredVideoSettings(this.db, workspace.video, workspace.project, undefined, 'I2VA')
      : undefined;
    // 后续段落固定以首帧续接；未配置默认时，兼容本次显式指定且同时支持 I2VA 的旧工作流。
    const continuationGeneration = continuationSettings?.resolvedTarget?.modes.includes('I2VA')
      ? continuationSettings.resolvedTarget
      : !continuationSettings?.target && generation?.modes.includes('I2VA')
        ? generation
        : undefined;
    const workflowId =
      input.operation === 'continuous:image'
        ? imageTarget?.source === 'workflow'
          ? (input.workflowId ?? imageTarget.workflowId)
          : undefined
        : input.operation === 'continuous:idea'
          ? undefined
          : generation?.workflow?.id;
    if (isVideo || isPlan)
      assert(
        generation && (!mode || generation.modes.includes(mode)),
        'WORKFLOW_NOT_CONFIGURED',
        '请为当前操作选择支持此生成方式的视频模型或工作流。',
      );
    const workflow = workflowId
      ? this.db.require<import('../../shared/domain').Workflow>('workflow', workflowId)
      : undefined;
    const refs = isVideo && mode === 'I2VA' ? selectedSegment.references : [];
    const files = refs.map((ref) => {
      const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
      assert(version.projectId === workspace.project.id, 'PROJECT_MISMATCH');
      return version.fileId;
    });
    if (isVideo && mode === 'I2VA') assert(files.length > 0, 'MISSING_INPUT', '请先选择起始帧。');
    const duration = workspace.segments.reduce(
      (totalSeconds, segment) =>
        totalSeconds +
        (segment.adoptedSelection
          ? (segment.adoptedSelection.outUs - segment.adoptedSelection.inUs) / 1e6
          : 0),
      0,
    );
    const previous = selectedSegment.continuationSource
      ? workspace.segments.find(
          (segment) => segment.id === selectedSegment.continuationSource!.segmentId,
        )
      : undefined;
    const data = {
      generation_plan: workspace.segments
        .filter((selectedSegment) => selectedSegment.continuousPlanned)
        .map((selectedSegment) => ({
          index: selectedSegment.order + 1,
          title: selectedSegment.title,
          description: selectedSegment.description,
          seconds: selectedSegment.plannedSeconds,
        })),
      segment_index: selectedSegment.order + 1,
      workflow_limits: generation
        ? {
            minSeconds: generation.minSeconds,
            maxSeconds: generation.maxSeconds,
            durationOptions: generation.durationOptions,
          }
        : null,
      ...(isPlan
        ? {
            continuation_workflow_limits: continuationGeneration
              ? {
                  generationMode: 'I2VA',
                  generationTarget: continuationGeneration.name,
                  minSeconds: continuationGeneration.minSeconds,
                  maxSeconds: continuationGeneration.maxSeconds,
                  durationOptions: continuationGeneration.durationOptions,
                }
              : null,
          }
        : {}),
      creative: workspace.video.brief,
      motion_intent: workspace.video.continuous?.motionIntent ?? '',
      shot_description: selectedSegment.description || workspace.video.brief,
      segment_seconds: selectedSegment.plannedSeconds,
      adopted_seconds: duration,
      target_seconds: workspace.video.continuous?.targetSeconds ?? '',
      generation_mode: mode ?? '',
      reference_assets: refs,
      // 持续镜头只有 T2VA/I2VA，不带参考音频；与分镜共用的写法模板仍需要这个占位符。
      reference_audios: [],
      first_frame: refs[0] ?? null,
      previous_prompt: previous?.prompts[previous.prompts.submitLanguage] ?? '',
      source_frame: selectedSegment.continuationSource ?? null,
      visual_style: resolveVisualStyle(workspace.video, workspace.project),
      aspect_ratio: workspace.video.spec.aspectRatio,
    };
    const values = Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]),
    );
    return {
      workspace,
      selectedSegment,
      files,
      mode,
      workflow,
      workflowId,
      generation,
      continuationGeneration,
      generationSignature: JSON.stringify({
        target: videoSettings?.target,
        model: generation?.model,
        workflow: generation?.workflow,
        providerRevision: generation?.provider?.revision,
        ...(isPlan ? { continuation: continuationGeneration } : {}),
      }),
      values: { ...values, context_json: JSON.stringify(data) },
      fingerprint: planFingerprint(workspace),
    };
  }
  private context(input: ContinuousAuthoringInput) {
    const context = this.contextData(input);
    const request = this.request(input, context);
    return { ...context, w: context.workspace, s: context.selectedSegment, request };
  }
  /** 按执行动作构造请求；适配改写也返回 operationRevision，供结果写回前的过期检查使用。 */
  private request(
    input: ContinuousAuthoringInput,
    context: ReturnType<ContinuousAuthoringService['contextData']>,
  ) {
    const base = {
      ...input,
      workflowId: context.workflowId,
      generationMode: context.mode,
      values: context.values,
    };
    if (input.step === undefined) return resolveVideoRequest(this.db, base);
    assertRunStep(input.step);
    assert(
      ['continuous:first', 'continuous:continue'].includes(input.operation) && context.mode,
      'INVALID_OPERATION',
      '只有首段与续接支持选择执行方式。',
    );
    if (input.step === 'describe') return resolveVideoRequest(this.db, base);
    return buildRewriteRequest(this.db, {
      workflow: context.workflowId
        ? this.db.get<Workflow>('workflow', context.workflowId)?.data
        : undefined,
      mode: context.mode,
      values: this.rewriteValues(context),
      description: context.selectedSegment.prompts.description,
    });
  }
  /**
   * 适配改写与分镜制作共用同一套写法模板，变量语义保持一致：brief 指待改写描述，
   * target_seconds 与 video_target_seconds 均指全片目标；当前段时长使用 segment_seconds。
   * 持续镜头的引用是 AssetRef，原样提供，图片内容另由 attachVisionInputs 附加。
   */
  private rewriteValues(context: ReturnType<ContinuousAuthoringService['contextData']>) {
    const { workspace, selectedSegment, mode, values } = context;
    const video = workspace.video;
    const videoTargetSeconds = video.continuous?.targetSeconds ?? video.spec.targetSeconds;
    return {
      ...values,
      project_name: workspace.project.name,
      video_title: video.title,
      video_brief: video.brief,
      video_target_seconds: videoTargetSeconds,
      target_seconds: videoTargetSeconds,
      segment_seconds_fixed: selectedSegment.plannedSeconds.toFixed(2),
      width: video.spec.width,
      height: video.spec.height,
      fps: video.spec.fps,
      video_spec: JSON.stringify(video.spec),
      script: '',
      storyboard: '',
      assets: '',
      segment: JSON.stringify({
        index: selectedSegment.order + 1,
        title: selectedSegment.title,
        description: selectedSegment.description,
        seconds: selectedSegment.plannedSeconds,
        generationMode: mode,
      }),
      last_frame: 'null',
      storyboard_grid: 'null',
      mode_requirements: mode ? MODE_REQUIREMENTS[mode] : '',
      h3_format: mode ? H3_FORMATS[mode] : '',
    };
  }
  async preview(input: ContinuousAuthoringInput) {
    const c = this.context(input);
    return {
      ...c.request,
      messages: await attachVisionInputs(c.request.messages, c.files, this.db, this.assets.media),
    };
  }
  templateContext(input: ContinuousAuthoringInput) {
    const context = this.contextData(input);
    return {
      currentValues: resolveVideoValues(this.db, {
        ...input,
        workflowId: context.workflowId,
        generationMode: context.mode,
        values: context.values,
      }),
    };
  }
  async generate(
    input: ContinuousAuthoringInput,
  ): Promise<{ applied: boolean; content: unknown; reason?: string; segmentRevision?: number }> {
    const before = this.context(input),
      { provider, model } = this.settings.resolveModel(before.w.project.defaultModelRef),
      messages = await attachVisionInputs(
        before.request.messages,
        before.files,
        this.db,
        this.assets.media,
      );
    const text = await this.llm.generate(provider, model, messages, {
      stage: before.request.template.label,
      projectId: before.w.project.id,
      videoId: input.videoId,
      segmentId: before.s.id,
      mode: before.mode,
      template: { ...before.request.template, step: input.step },
    });
    const record = this.db.put(
      'authoring_response',
      randomUUID(),
      {
        videoId: input.videoId,
        operation: input.operation,
        segmentId: before.s.id,
        raw: text,
        template: before.request.template,
        applied: false,
      },
      0,
      input.videoId,
    ).data;
    let fresh: ReturnType<ContinuousAuthoringService['context']>;
    try {
      fresh = this.context(input);
    } catch {
      return { applied: false, content: text, reason: '来源或配置已变化；原始响应已保留。' };
    }
    if (
      fresh.request.operationRevision !== before.request.operationRevision ||
      fresh.s.revision !== before.s.revision ||
      fresh.w.video.revision !== before.w.video.revision ||
      fresh.generationSignature !== before.generationSignature ||
      (input.operation === 'continuous:plan' && fresh.fingerprint !== before.fingerprint)
    )
      return { applied: false, content: text, reason: '模板或当前内容已变化；原始响应已保留。' };
    // 首段与续接环节本身只写中文描述；只有“适配”得到最终提示词。
    const writesDescription =
      ['continuous:first', 'continuous:continue'].includes(input.operation) &&
      input.step !== 'adapt';
    if (writesDescription) {
      const description = text.trim();
      this.db.put('authoring_response', record.id, { ...record, applied: true }, record.revision);
      return {
        applied: true,
        content: description,
        segmentRevision: this.projects.saveSegment({
          ...fresh.s,
          prompts: { ...fresh.s.prompts, description },
        }).revision,
      };
    }
    let content: unknown = text,
      segmentRevision: number | undefined;
    if (input.operation === 'continuous:plan') {
      const plan = parseContinuousPlan(
        text,
        fresh.generation!,
        fresh.w.video.continuous?.targetSeconds,
        fresh.continuationGeneration,
      );
      content = plan;
      applyContinuousPlan(this.db, this.projects, fresh.w, plan);
      segmentRevision = this.projects.workspace(input.videoId).segments[0].revision;
    } else if (input.operation === 'continuous:idea') {
      this.db.transaction(() => {
        const v = fresh.w.video;
        this.db.put(
          'video',
          v.id,
          {
            ...v,
            continuous: {
              firstMode: v.continuous?.firstMode ?? 'T2VA',
              ...v.continuous,
              motionIntent: text,
            },
          },
          v.revision,
        );
        const first = fresh.w.segments[0];
        if (first) {
          const shot = fresh.w.shots.find((shot) => shot.id === first.shotId);
          if (shot)
            this.db.put(
              'shot',
              shot.id,
              { ...shot, description: v.brief, motionIntent: text },
              shot.revision,
            );
          if (!first.continuousPlanned) this.projects.saveSegment({ ...first, description: text });
        }
      });
    } else {
      // 适配环节按请求时的语言解析（H3 写法跟随设置）；起始画面提示词固定双语。
      const pair = parseGeneratedPrompts(
        text,
        'language' in before.request ? before.request.language : 'bilingual',
      );
      content = pair;
      if (input.operation === 'continuous:image') {
        const v = fresh.w.video;
        let asset = v.continuous?.initialAssetId
          ? this.db.get<Asset>('asset', v.continuous.initialAssetId)?.data
          : undefined;
        if (!asset)
          asset = this.assets.create({
            projectId: v.projectId,
            type: 'frame',
            name: `${v.title} · 起始图`,
            description: v.brief,
          });
        this.assets.save({ ...asset, prompt: pair.en || pair.zh || '' });
        this.db.put(
          'video',
          v.id,
          {
            ...v,
            continuous: {
              firstMode: v.continuous?.firstMode ?? 'T2VA',
              motionIntent: v.continuous?.motionIntent ?? '',
              ...v.continuous,
              initialAssetId: asset.id,
            },
          },
          v.revision,
        );
      } else {
        segmentRevision = this.projects.saveSegment({
          ...fresh.s,
          generationMode: fresh.mode,
          promptsForMode: fresh.mode,
          prompts: mergeWrittenPrompts(fresh.s.prompts, pair),
        }).revision;
      }
    }
    this.db.put('authoring_response', record.id, { ...record, applied: true }, record.revision);
    return { applied: true, content, segmentRevision };
  }
}
