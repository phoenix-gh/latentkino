import {
  resolveSegmentVoices,
  voiceSignature,
  workflowAcceptsAudio,
} from '../../shared/segment-voices';
import {
  assetSummary,
  assetSummaryFields,
  videoReferenceText,
  isDesignAsset,
} from '../../shared/asset-content';
import { assetEditableContent, assetWithDraft } from '../../shared/asset-editing';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { resolveVisualStyle } from '../../shared/visual-style';
import {
  assertBoardPlanSource,
  boardShotForSegment,
  segmentHasContent,
} from '../storyboard/plan-source';
import { extractedAssetsSchema, applyExtractedAssets } from '../assets/extraction';
import { resolveSharedPicks, type AssetResolution } from '../../shared/asset-extraction';
import { AssetService } from '../assets/service';
import { AssetDraftService } from '../assets/draft-service';
import { StoryboardService, type BRollDraft } from '../storyboard/service';
import { parseBRollMarkers } from '../b-roll/markers';
import { clampNoteDuration } from '../editing/note-clips';
import type { EditNote } from '../editing/types';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { mergeWrittenPrompts, parseGeneratedPrompts } from './parse-prompts';
import { attachVisionInputs } from './vision-inputs';
import { MediaStore } from '../../storage/media-store';
import { H3_FORMATS } from '../prompts/h3-catalog';
import { assertModeInputs, modeReferences, MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { resolveKeyframes } from '../jobs/keyframes';
import { PromptTemplateService } from '../prompts/service';
import { resolvePrompt } from '../prompts/prompt-resolver';
import { buildRewriteRequest } from '../prompts/adapter-runtime';
import { workflowAdapterId } from '../prompts/adapter-templates';
import { writeH3FixedPrompt } from '../prompts/h3-fixed-adapter';
import { BUILTIN_ADAPTER_IDS } from '../../shared/prompt-adapter';
import { selectTemplate } from '../prompts/template-source';
import { AssetTemplateService } from '../prompts/asset-template-service';
import {
  ASSET_TEMPLATE_STAGES,
  ASSET_TEMPLATE_TYPES,
  assetDesignSignature,
  type AssetTemplateStage,
} from '../../shared/asset-template';
import { PROMPT_DEFINITIONS, type PromptKey, type PromptPairTemplate } from '../prompts/catalog';
import type { PromptOperation } from '../prompts/preset-types';
import { outputRequirements } from '../prompts/output-requirements';
import { renderTemplateTexts, type PromptValues } from '../prompts/template-runtime';
import {
  authoringValues,
  characterInfoJson,
  promptAssetSummary,
  scriptAssetSummary,
  promptShot,
} from '../prompts/context';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { SettingsService } from '../settings/service';
import { LlmClient, type LlmGenerateOptions } from './llm-client';
import {
  STAGES,
  assert,
  type Stage,
  type StageRevision,
  type Mode,
  type Project,
  type Video,
  type Segment,
  type Asset,
  type AssetVersion,
  type Workflow,
  type Workspace,
  type MediaFile,
  type VideoGenerationTarget,
} from '../../shared/domain';
import { SHOT_MODES } from '../storyboard/shot-mode';
import { shotTextForModel } from '../storyboard/shot-text';
import { panelsFromBeats } from '../storyboard/panels';
import { KeyframeService } from '../storyboard/keyframe-service';
import { beatsToTimelineText } from '../storyboard/shot-beats';
import { plainShotText } from '../storyboard/shot-text';
import { resolveReferenceRetention } from '../../shared/reference-retention';
import type { BoardShot, ShotBeat, StoryboardState } from '../storyboard/types';
const shots = z
  .array(
    z.object({
      id: z.string().optional(),
      shots: z
        .array(
          z.object({
            start: z.number().nonnegative(),
            end: z.number().positive(),
            text: z.string(),
          }),
        )
        .optional(),
      transition: z.string().optional(),
      ambience: z.string().optional(),
      adoptedVersionId: z.string().optional(),
      referenceVersionIds: z.array(z.string()).optional(),
      title: z.string().min(1),
      description: z.string(),
      seconds: z.number().min(1).max(600),
      zh: z.string().optional(),
      en: z.string().optional(),
      assetNames: z.array(z.string()).optional(),
      generationMode: z.enum(SHOT_MODES).optional(),
    }),
  )
  .min(1)
  .max(100);
const assetsSchema = extractedAssetsSchema;
/** 按简述重写镜头的模型输出：只有本段的镜头和环境声。 */
const rewrittenShotsSchema = z.object({
  shots: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      text: z.string(),
    }),
  ),
  ambience: z.string().optional(),
});
// “B-roll 设计”环节的模型返回：每条剧本标记一个分镜段。
const bRollReplySchema = z.array(
  z.object({
    index: z.number().int(),
    title: z.string().min(1),
    description: z.string().default(''),
    shots: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })).min(1),
    seconds: z.number().positive(),
    ambience: z.string().optional(),
    assetNames: z.array(z.string()).optional(),
    graphic: z
      .object({
        template: z.enum(['card', 'corner', 'title']),
        lines: z.array(z.string().min(1)).min(1),
      })
      .optional(),
  }),
);
// “剪辑要点分析”环节的模型返回：每项一个剪辑占位。
const editNotesReplySchema = z.array(
  z.object({
    kind: z.string().min(1).max(40),
    title: z.string().max(200),
    hint: z.string().max(1000).default(''),
    placement: z.enum(['start', 'end', 'none']).catch('none'),
    seconds: z.number().positive().catch(2),
    suggestions: z
      .array(z.object({ segment: z.number().int(), start: z.number(), end: z.number() }))
      .max(10)
      .optional(),
  }),
);
const imageCreationStageSchema = z
  .object({
    projectId: z.string().min(1),
    assetType: z.enum(ASSET_TEMPLATE_TYPES),
    name: z.string(),
    stage: z.enum(ASSET_TEMPLATE_STAGES),
    brief: z.string().optional(),
    design: z.string().optional(),
    prompt: z.string().optional(),
    templateSelections: z
      .object({
        design: z.string().min(1).optional(),
        imagePrompt: z.string().min(1).optional(),
        composition: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    assetId: z.string().min(1).optional(),
    draftRevision: z.number().int().nonnegative().optional(),
    // 本次出图选择的尺寸，只填入图片提示词的 {{image_size}}。
    imageSize: z
      .string()
      .regex(/^(auto|\d{2,5}x\d{2,5})$/)
      .optional(),
  })
  .strict();
export class AuthoringService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private settings: SettingsService,
    private llm: LlmClient,
    private prompts = new PromptTemplateService(db),
  ) {}
  latest(videoId: string, stage: Stage) {
    return this.db
      .list<StageRevision>('stage', videoId)
      .filter((r) => r.stage === stage)
      .at(-1);
  }
  save(input: {
    videoId: string;
    stage: Stage;
    content: unknown;
    expectedRevision?: number;
  }): StageRevision {
    const video = this.db.require<Video>('video', input.videoId),
      previous = this.latest(video.id, input.stage);
    if (input.expectedRevision !== undefined)
      assert(previous?.revision === input.expectedRevision, 'REVISION_CONFLICT');
    if (input.stage === 'plan')
      for (const segment of this.projects.workspace(video.id).segments) {
        if (segment.confirmedRevision !== undefined)
          this.db.put(
            'segment',
            segment.id,
            { ...segment, confirmedRevision: undefined },
            segment.revision,
          );
      }
    const row = this.db.put(
      'stage',
      randomUUID(),
      {
        videoId: video.id,
        stage: input.stage,
        content: input.content,
        status: 'pending_confirmation',
        dependencyIds: this.db
          .list<StageRevision>('stage', video.id)
          .filter((r) => r.status === 'confirmed')
          .map((r) => r.id),
      },
      0,
      video.id,
    ).data as StageRevision;
    const stageStates = this.projects.invalidate(video.stageStates, input.stage);
    stageStates[input.stage] = 'pending_confirmation';
    this.db.put('video', video.id, { ...video, stageStates }, video.revision);
    return row;
  }
  confirm(
    input: {
      videoId: string;
      stage: Stage;
      segmentIds?: string[];
      assetsStageId?: string;
      assetResolutions?: AssetResolution[];
    },
    generateAsset?: (assetId: string) => unknown,
  ): StageRevision {
    return this.db.transaction(() => {
      const v = this.db.require<Video>('video', input.videoId),
        index = STAGES.indexOf(input.stage);
      assert(index >= 0, 'INVALID_STAGE');
      if (input.stage === 'script')
        assert(v.stageStates.brief === 'confirmed', 'PREVIOUS_STAGE_UNCONFIRMED', '请先确认创意。');
      if (['assets', 'storyboard'].includes(input.stage))
        assert(
          String(this.latest(v.id, 'script')?.content ?? '').trim(),
          'INVALID_SCRIPT',
          '请先保存故事脚本。',
        );
      if (input.stage === 'plan')
        assert(
          this.latest(v.id, 'storyboard') || v.stageStates.assets === 'confirmed',
          'PREVIOUS_STAGE_UNCONFIRMED',
          '请先规划分镜。',
        );
      let r = this.latest(v.id, input.stage);
      if (input.stage === 'assets' && input.assetsStageId)
        assert(
          r?.id === input.assetsStageId,
          'REVISION_CONFLICT',
          '素材清单已变化，请重新核对后确认。',
        );
      if (input.stage === 'assets' && r?.status === 'confirmed') return r;
      if (!r) {
        let content: unknown = '';
        if (input.stage === 'brief') content = v.brief;
        if (input.stage === 'assets')
          content = this.db
            .list<Asset>('asset', v.projectId)
            .filter((a) => !a.deletedAt && isDesignAsset(a) && (!a.videoId || a.videoId === v.id));
        if (input.stage === 'plan') content = this.projects.workspace(v.id).segments;
        r = this.save({ videoId: v.id, stage: input.stage, content });
      }
      if (input.stage === 'brief') assert(v.brief.trim(), 'EMPTY_BRIEF', '请先输入创意。');
      if (input.stage === 'script')
        assert(
          typeof r.content === 'string' && r.content.trim(),
          'INVALID_SCRIPT',
          '请填写故事脚本。',
        );
      if (input.stage === 'storyboard') shots.parse(r.content);
      if (input.stage === 'assets') {
        const pending = assetsSchema.safeParse(r.content);
        assert(pending.success, 'INVALID_ASSETS', '素材方案格式不正确，请调整或重新生成后再确认。');
        if (pending.success)
          applyExtractedAssets(this.db, v, pending.data, input.assetResolutions, generateAsset);
      }
      if (input.segmentIds !== undefined) assert(input.stage === 'plan', 'INVALID_STAGE');
      if (input.stage === 'plan') {
        const segments = this.projects.workspace(v.id).segments;
        if (input.segmentIds !== undefined)
          assert(
            input.segmentIds.length > 0 &&
              new Set(input.segmentIds).size === input.segmentIds.length &&
              input.segmentIds.every((id) => segments.some((s) => s.id === id)),
            'INVALID_SEGMENTS',
            '请选择当前视频中的有效段落。',
          );
        const targets = input.segmentIds
          ? segments.filter((s) => input.segmentIds!.includes(s.id))
          : segments;
        for (const s of targets) {
          assertBoardPlanSource(this.db, s);
          const label = `第 ${s.order + 1} 段「${s.title}」`;
          assert(
            segmentHasContent(this.db, s),
            'EMPTY_PROMPT',
            `${label}：请填写本段简述或镜头内容。`,
          );
          assert(
            s.prompts[s.prompts.submitLanguage].trim(),
            'EMPTY_PROMPT',
            `${label}：请填写${s.prompts.submitLanguage === 'zh' ? '中文' : '英文'}最终提示词。`,
          );
          this.db.put(
            'segment',
            s.id,
            { ...s, promptsForMode: s.generationMode ?? 'T2VA', confirmedRevision: s.revision + 1 },
            s.revision,
          );
        }
      }
      if (input.stage === 'review')
        assert(
          this.projects.workspace(v.id).segments.every((s) => s.adoptedResultId),
          'RESULT_NOT_ADOPTED',
          '请先为全部段落采用满意的结果。',
        );
      const status =
        input.stage === 'plan' &&
        !this.projects.workspace(v.id).segments.every((s) => s.confirmedRevision === s.revision)
          ? 'pending_confirmation'
          : 'confirmed';
      const saved = this.db.put('stage', r.id, { ...r, status }, r.revision).data as StageRevision;
      const current = this.db.require<Video>('video', v.id);
      this.db.put(
        'video',
        v.id,
        { ...current, stageStates: { ...current.stageStates, [input.stage]: status } },
        current.revision,
      );
      return saved;
    });
  }
  /** assets 默认为工作区全部可用素材；段落提示词只传本段涉及的素材。 */
  private context(
    w: Workspace,
    assets = this.availableAssets(w),
    summarize: (asset: Asset) => object = promptAssetSummary,
  ) {
    return authoringValues({
      creative: w.video.brief,
      spec: w.video.spec,
      style: resolveVisualStyle(w.video, w.project),
      script: this.latest(w.video.id, 'script')?.content,
      storyboard: this.latest(w.video.id, 'storyboard')?.content,
      assets: assets.map(summarize),
      projectName: w.project.name,
      videoTitle: w.video.title,
    });
  }
  /** 翻译只需原文与语言；脚本、分镜和素材仍可通过各自占位符显式引用。 */
  private translationValues(w: Workspace, segment: Segment, from: 'zh' | 'en') {
    const values = {
      ...this.context(w),
      source_prompt: segment.prompts[from],
      source_language: from === 'zh' ? '中文' : '英文',
      target_language: from === 'zh' ? '英文' : '中文',
    };
    values.context_json = JSON.stringify({
      sourcePrompt: values.source_prompt,
      sourceLanguage: values.source_language,
      targetLanguage: values.target_language,
    });
    return values;
  }
  private availableAssets(w: Workspace) {
    return w.assets.filter((asset) => !asset.deletedAt && isDesignAsset(asset));
  }
  private model(project: Project) {
    return this.settings.resolveModel(project.defaultModelRef);
  }

  private stagePromptValues(workspace: Workspace, stage: string) {
    // 规划分镜和视频段落都使用生效方案的单次限制，API 模型不需要 ComfyUI 工作流。
    const generation =
      stage === 'plan' || stage === 'storyboard'
        ? resolveStoredVideoSettings(this.db, workspace.video, workspace.project).resolvedTarget
        : undefined;
    // 故事脚本只参考共享库里的角色、场景和道具；本集素材是从上一版脚本提取的，
    // 带进来会让新脚本迁就旧素材。素材提取等后续环节仍看到全部可用素材。
    const assets =
      stage === 'script'
        ? this.availableAssets(workspace).filter((asset) => !asset.videoId)
        : undefined;
    const values = {
      // 写脚本只需要素材名称、类型和角色特点，见 scriptAssetSummary。
      ...this.context(
        workspace,
        assets,
        stage === 'script' ? scriptAssetSummary : promptAssetSummary,
      ),
      workflow_limits: generation
        ? JSON.stringify({
            maxSeconds: generation.maxSeconds,
            minSeconds: generation.workflow
              ? generation.workflow.minSeconds
              : generation.minSeconds,
            durationOptions: generation.durationOptions,
          })
        : '',
    };
    if (generation)
      values.context_json = JSON.stringify({
        ...JSON.parse(values.context_json),
        workflow_limits: JSON.parse(values.workflow_limits),
      });
    return values;
  }

  templateContext(input: {
    videoId: string;
    operation: PromptOperation;
    segmentId?: string;
    assetId?: string;
    shotId?: string;
    /** 关键帧图片提示词预览所属的镜头；缺省时取第一个镜头。 */
    beatId?: string;
    generationMode?: import('../../shared/domain').Mode;
  }) {
    const workspace = this.projects.workspace(input.videoId);
    let values: PromptValues;
    if (input.operation === 'storyboardImage' || input.operation === 'storyboardGrid') {
      assert(input.shotId, 'SHOT_REQUIRED', '请选择具体分镜后查看真实预览。');
      const storyboard = new StoryboardService(
        this.db,
        this.projects,
        new AssetService(this.db, ''),
        this.settings,
        this.llm,
        {} as any,
      );
      if (input.operation === 'storyboardGrid') {
        values = storyboard.promptContext({ videoId: input.videoId, shotId: input.shotId }).values;
      } else {
        const { shot } = storyboard.requireShot(input.videoId, input.shotId);
        values = new KeyframeService(
          this.db,
          storyboard,
          new AssetService(this.db, ''),
          {} as any,
        ).promptContext({
          videoId: input.videoId,
          shotId: input.shotId,
          beatId: input.beatId ?? shot.shots[0].id,
        }).values;
      }
    } else if (input.operation === 'translate') {
      assert(input.segmentId, 'SEGMENT_REQUIRED', '请选择具体段落后查看真实预览。');
      const segment = workspace.segments.find((item) => item.id === input.segmentId);
      assert(segment, 'NOT_FOUND');
      values = this.translationValues(workspace, segment, segment.prompts.submitLanguage);
    } else {
      assert(PROMPT_DEFINITIONS[input.operation as PromptKey], 'INVALID_TEMPLATE');
      values = this.stagePromptValues(workspace, input.operation);
    }
    return {
      currentValues: { ...values, output_requirements: outputRequirements(input.operation) },
    };
  }

  previewTemplate(
    input: Parameters<AuthoringService['templateContext']>[0] & {
      templateOverride?: PromptPairTemplate;
    },
  ) {
    const { currentValues } = this.templateContext(input);
    const pair =
      input.templateOverride ??
      this.prompts.forVideo(input.videoId).get(input.operation as PromptKey);
    const definition = PROMPT_DEFINITIONS[input.operation as PromptKey];
    assert(definition, 'INVALID_TEMPLATE');
    const [system, task] = renderTemplateTexts(
      [pair.systemPrompt, pair.taskPrompt],
      currentValues,
      { allowedVariables: definition.variables.map(([key]) => key) },
    );
    return {
      messages: [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: task },
      ],
      currentValues,
    };
  }

  /** 视频模板编辑器的“示例值”预览：使用当前视频画风，其余变量取示例数据，不读取真实任务。 */
  previewExampleTemplate(input: {
    videoId: string;
    operation: PromptOperation;
    templateOverride?: PromptPairTemplate;
  }) {
    const pair =
      input.templateOverride ?? selectTemplate(this.db, input.operation, input.videoId).pair;
    const workspace = this.projects.workspace(input.videoId);
    const preview = this.prompts.preview(
      { key: input.operation as PromptKey, ...pair },
      resolveVisualStyle(workspace.video, workspace.project),
    );
    return {
      messages: [
        { role: 'system' as const, content: preview.system },
        { role: 'user' as const, content: preview.task },
      ],
    };
  }
  /**
   * 生成脚本、分镜或素材方案。options.onText 提供时以流式请求，把到目前为止的全文交给它；
   * 结果只在完整生成后保存，中途取消或失败时已有内容保持不变。
   */
  async generate(
    input: { videoId: string; stage: Stage },
    options: LlmGenerateOptions = {},
  ): Promise<StageRevision> {
    const w = this.projects.workspace(input.videoId),
      index = STAGES.indexOf(input.stage);
    assert(index > 0 && index < 5 && input.stage !== 'plan', 'INVALID_STAGE');
    if (input.stage === 'script') assert(w.video.brief.trim(), 'EMPTY_BRIEF', '请先填写创意。');
    else
      assert(
        String(this.latest(w.video.id, 'script')?.content ?? '').trim(),
        'INVALID_SCRIPT',
        '请先保存故事脚本。',
      );
    const beforeRevision = w.video.revision;
    const { provider, model } = this.model(w.project);
    const values = this.stagePromptValues(w, input.stage);
    const request = resolvePrompt(this.db, {
      operation: input.stage as 'script' | 'storyboard' | 'assets',
      videoId: w.video.id,
      values,
    });
    const text = await this.llm.generate(
      provider,
      model,
      request.messages,
      {
        stage: request.template.label,
        projectId: w.project.id,
        projectName: w.project.name,
        videoId: w.video.id,
        videoTitle: w.video.title,
        template: request.template,
      },
      options,
    );
    assert(
      this.db.require<Video>('video', w.video.id).revision === beforeRevision,
      'REVISION_CONFLICT',
      '生成过程中内容已修改，结果未覆盖当前编辑，请重新生成。',
    );
    let content: unknown = text;
    if (input.stage !== 'script') {
      try {
        content = JSON.parse(text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
      } catch {
        /* Preserve malformed text for manual correction. */
      }
    }
    // 素材清单里本集要用的共享素材统一记为“选用”，模型漏挑而剧本提到的也补上。
    if (input.stage === 'assets')
      content = resolveSharedPicks(
        content,
        this.db.list<Asset>('asset', w.project.id),
        w.video.id,
        String(this.latest(w.video.id, 'script')?.content ?? ''),
      );
    const saved = this.save({ ...input, content });
    return saved;
  }
  /**
   * 生成 B-roll：读出剧本里的【B-roll】标记（含插入的原句），交给“B-roll 设计”环节的 LLM，
   * 每条标记设计一个分镜段，写成排在主线之后的 B-roll 分镜段。
   * 模型返回不合法时整体报错、分镜段不变；漏掉的标记列在 missing 里，已有的对应分镜段保持原样。
   */
  async generateBRoll(input: {
    videoId: string;
  }): Promise<StoryboardState & { generated: number; missing: string[] }> {
    const storyboard = new StoryboardService(
      this.db,
      this.projects,
      new AssetService(this.db, ''),
      this.settings,
      this.llm,
      {} as any,
    );
    const workspace = this.projects.workspace(input.videoId);
    const script = String(this.latest(workspace.video.id, 'script')?.content ?? '');
    const markers = parseBRollMarkers(script);
    assert(
      markers.length > 0,
      'NO_B_ROLL',
      '剧本里没有 B-roll 设计，请先在剧本里写【B-roll】标记。',
    );
    // 主线分镜段（不含已生成的 B-roll）连同镜头文字交给模型，让角色声音和场景保持一致。
    const mainBoard = storyboard
      .get({ videoId: workspace.video.id })
      .shots.filter((shot) => !shot.bRollKey);
    const values: PromptValues = {
      ...this.stagePromptValues(workspace, 'storyboard'),
      b_roll_designs: JSON.stringify(
        markers.map(({ index, kind, design, scene, sourceLine }) => ({
          index,
          kind,
          design,
          scene,
          sourceLine,
        })),
      ),
      board_outline: mainBoardText(mainBoard),
    };
    const request = resolvePrompt(this.db, {
      operation: 'bRoll',
      videoId: workspace.video.id,
      values,
    });
    const { provider, model } = this.model(workspace.project);
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: request.template.label,
      projectId: workspace.project.id,
      projectName: workspace.project.name,
      videoId: workspace.video.id,
      videoTitle: workspace.video.title,
      template: request.template,
    });
    let raw: unknown;
    try {
      raw = JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      raw = undefined;
    }
    const parsed = bRollReplySchema.safeParse(raw);
    assert(
      parsed.success,
      'INVALID_B_ROLL',
      '模型返回的内容不是 B-roll 列表，分镜段保持不变，请重试。',
    );
    const indexes = parsed.data.map((item) => item.index);
    assert(
      new Set(indexes).size === indexes.length &&
        indexes.every((index) => index >= 0 && index < markers.length),
      'INVALID_B_ROLL',
      '模型返回的 B-roll 序号与剧本里的设计对不上，分镜段保持不变，请重试。',
    );
    assert(
      parsed.data.every((item) => item.shots.some((beat) => beat.text.trim())),
      'EMPTY_B_ROLL',
      '模型返回的 B-roll 里有空镜头，分镜段保持不变，请重试。',
    );
    const drafts: BRollDraft[] = parsed.data.map((item) => ({
      marker: markers[item.index],
      title: item.title.trim(),
      description: item.description.trim(),
      shots: item.shots,
      seconds: item.seconds,
      ambience: item.ambience?.trim() ?? '',
      assetNames: [...new Set(item.assetNames ?? [])],
      ...(item.graphic ? { graphic: item.graphic } : {}),
    }));
    const state = storyboard.applyBRoll({
      videoId: workspace.video.id,
      drafts,
      markerKeys: markers.map((marker) => marker.key),
    });
    const missing = markers.filter((marker) => !indexes.includes(marker.index)).map((m) => m.key);
    return { ...state, generated: drafts.length, missing };
  }

  /**
   * 剪辑要点分析：把剧本（去掉 B-roll 标记）和本集主线视频段清单交给“剪辑要点分析”环节，
   * 读出剪辑占位（如冷开场）。结果只返回给剪辑页，由界面并入剪辑工程后照常保存。
   * 推荐素材不合法（段序号不在清单里、起止超出该段时长）时丢掉，占位本身保留。
   */
  async analyzeEditNotes(input: { videoId: string }): Promise<{ notes: EditNote[] }> {
    const workspace = this.projects.workspace(input.videoId);
    const script = String(this.latest(workspace.video.id, 'script')?.content ?? '');
    assert(script.trim(), 'SCRIPT_MISSING', '这个视频还没有剧本，无法分析剪辑要点。');
    const segments = editSegmentList(this.db, workspace);
    const values: PromptValues = {
      ...this.stagePromptValues(workspace, 'storyboard'),
      edit_segments: JSON.stringify(
        segments.map((item, index) => ({
          index: index + 1,
          title: item.title,
          seconds: item.seconds,
          adopted: item.adopted,
          shots: item.shots,
        })),
      ),
    };
    const request = resolvePrompt(this.db, {
      operation: 'editNotes',
      videoId: workspace.video.id,
      values,
    });
    const { provider, model } = this.model(workspace.project);
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: request.template.label,
      projectId: workspace.project.id,
      projectName: workspace.project.name,
      videoId: workspace.video.id,
      videoTitle: workspace.video.title,
      template: request.template,
    });
    let raw: unknown;
    try {
      raw = JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      raw = undefined;
    }
    const parsed = editNotesReplySchema.safeParse(raw);
    assert(parsed.success, 'INVALID_EDIT_NOTES', '模型返回的内容不是剪辑占位列表，请重试。');
    const notes: EditNote[] = parsed.data.map((item) => ({
      id: randomUUID(),
      kind: item.kind.trim(),
      title: item.title.trim(),
      hint: item.hint.trim(),
      placement: item.placement,
      durationUs: clampNoteDuration(item.seconds * 1e6),
      suggestions: (item.suggestions ?? []).flatMap((suggestion) => {
        const segment = segments[suggestion.segment - 1];
        const valid =
          !!segment &&
          suggestion.start >= 0 &&
          suggestion.end > suggestion.start &&
          suggestion.end <= segment.seconds + 0.001;
        if (!valid) return [];
        return [
          {
            segmentId: segment.id,
            inUs: Math.round(suggestion.start * 1e6),
            outUs: Math.round(Math.min(suggestion.end, segment.seconds) * 1e6),
          },
        ];
      }),
    }));
    return { notes };
  }

  /**
   * 按用户改写的本段简述，重写一个分镜段的镜头和环境声。
   * 写镜头的规矩沿用当前方案“分镜设计”模板的系统提示词，整集的输出要求换成只输出本段；
   * 本段标题、时长和参考素材不变。结果返回给界面放进编辑内容，由用户照常保存，不直接写库。
   */
  async rewriteBoardShots(input: {
    videoId: string;
    shotId: string;
  }): Promise<{ shots: ShotBeat[]; ambience: string }> {
    const storyboard = new StoryboardService(
      this.db,
      this.projects,
      new AssetService(this.db, ''),
      this.settings,
      this.llm,
      {} as any,
    );
    const { video, shot } = storyboard.requireShot(input.videoId, input.shotId);
    const workspace = this.projects.workspace(video.id);
    const board = storyboard
      .get({ videoId: video.id })
      .shots.filter((item) => item.active)
      .sort((first, second) => first.order - second.order);
    const position = board.findIndex((item) => item.id === shot.id);
    const stageValues = withoutScript(this.stagePromptValues(workspace, 'storyboard'));
    const values: PromptValues = {
      ...stageValues,
      storyboard_rules: this.storyboardRules(video.id, stageValues),
      board_segment: boardSegmentText(shot, storyboard.referenceNames(shot)),
      neighbor_shots: neighborShotsText(board[position - 1], board[position + 1]),
      board_outline: boardOutlineText(board, shot.id),
    };
    const request = resolvePrompt(this.db, {
      operation: 'storyboardRewrite',
      videoId: video.id,
      values,
    });
    const { provider, model } = this.model(workspace.project);
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: request.template.label,
      projectId: workspace.project.id,
      projectName: workspace.project.name,
      videoId: video.id,
      videoTitle: video.title,
      template: request.template,
    });
    let raw: unknown;
    try {
      raw = JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      raw = undefined;
    }
    const parsed = rewrittenShotsSchema.safeParse(raw);
    assert(parsed.success, 'INVALID_REWRITE', '模型返回的内容不是镜头列表，本段保持不变，请重试。');
    assert(
      parsed.data.shots.some((beat) => beat.text.trim()),
      'EMPTY_REWRITE',
      '模型没有返回镜头，本段保持不变，请重试。',
    );
    return {
      shots: storyboard.rewrittenBeats(video, shot, parsed.data.shots),
      ambience: parsed.data.ambience?.trim() || shot.ambience,
    };
  }

  /** 当前方案“分镜设计”的系统提示词，填好变量；整集分镜的输出要求留空，由调用方换成自己的。 */
  private storyboardRules(videoId: string, values: PromptValues): string {
    const selected = selectTemplate(this.db, 'storyboard', videoId);
    const [rules] = renderTemplateTexts(
      [selected.pair.systemPrompt],
      { ...values, output_requirements: '' },
      { allowedVariables: PROMPT_DEFINITIONS.storyboard.variables.map(([key]) => key) },
    );
    return rules.trim();
  }

  private segmentPromptContext(input: {
    videoId: string;
    segmentId: string;
    generationMode?: import('../../shared/domain').Mode;
    workflowId?: string;
    videoGeneration?: VideoGenerationTarget;
  }) {
    const workspace = this.projects.workspace(input.videoId);
    const selectedSegment = workspace.segments.find((segment) => segment.id === input.segmentId);
    assert(selectedSegment, 'NOT_FOUND');

    // 分镜段同步出的段落不需要先“规划段落”；旧版段落仍需要规划记录。
    const boardShot = boardShotForSegment(this.db, selectedSegment);
    assert(
      (boardShot || this.latest(workspace.video.id, 'plan')) &&
        segmentHasContent(this.db, selectedSegment),
      'PLAN_REQUIRED',
      '请先规划段落并填写镜头描述。',
    );
    assertBoardPlanSource(this.db, selectedSegment);
    const mode = input.generationMode ?? selectedSegment.generationMode ?? 'T2VA';
    assertModeInputs(mode, selectedSegment.references);
    const inputs = modeReferences(mode, selectedSegment.references);
    const { first, last } = resolveKeyframes(inputs);
    const references = inputs.map((ref, index) => {
      const version = workspace.assetVersions.find(
        (candidate) => candidate.id === ref.assetVersionId,
      );
      const asset = workspace.assets.find((candidate) => candidate.id === version?.assetId);
      assert(
        version && asset && version.projectId === workspace.project.id,
        'MISSING_INPUT',
        '引用素材已不可用，请重新选择。',
      );
      const file = this.db.get<MediaFile>('file', version.fileId);
      assert(
        file?.data.mime.startsWith('image/'),
        'MISSING_INPUT',
        '当前类型需要图片素材，请重新选择有效图片。',
      );
      // 宫格故事板只提供镜头设计，不带分镜段文字，避免被当作需要出现在画面中的素材。
      if (ref.role === 'storyboard')
        return { ...ref, number: index + 1, inputRole: 'storyboard', name: '故事板' };
      return {
        ...ref,
        number: index + 1,
        inputRole:
          mode === 'I2VA' && index === first
            ? 'first_frame'
            : mode === 'L2VA' && index === last
              ? 'last_frame'
              : mode === 'FL2VA'
                ? index === first
                  ? 'first_frame'
                  : index === last
                    ? 'last_frame'
                    : ref.role
                : ref.role,
        name: asset.name,
        type: asset.type,
        // 关键帧标明所属镜头（从 1 起），提示词只在那个镜头引用它。
        ...(ref.shotIndex === undefined ? {} : { shot: ref.shotIndex + 1 }),
        ...videoReferenceText(asset),
        // 参考生视频里作为主体的素材，带上分镜段设置的参考方式（H3 保留等级和说明）。
        ...(mode === 'Reference' && ref.shotIndex === undefined
          ? {
              retention: resolveReferenceRetention(
                boardShot?.referenceRetention?.[ref.assetVersionId],
                asset.type,
              ),
            }
          : {}),
      };
    });
    const { voices, referenceAudios } = this.promptVoices(
      input,
      workspace,
      selectedSegment,
      mode,
      references,
    );
    const source = selectedSegment.planSource
      ? this.db.get<StageRevision>('stage', selectedSegment.planSource.stageId)?.data
      : undefined;
    const startSeconds = workspace.segments
      .filter((item) => item.order < selectedSegment.order)
      .reduce((sum, item) => sum + item.plannedSeconds, 0);
    const sourcePlanItem = boardShot
      ? boardShot
      : source && Array.isArray(source.content)
        ? source.content[selectedSegment.planSource!.shotIndex]
        : undefined;
    const sourcePlanShot =
      sourcePlanItem && typeof sourcePlanItem === 'object'
        ? promptShot(sourcePlanItem, mode === 'Reference')
        : undefined;
    // 素材只取本段提交的图片、分镜引用和分镜点名的素材，避免模型写入未出场的角色或场景。
    const segmentVersionIds = new Set([
      ...inputs.map((ref) => ref.assetVersionId),
      ...(boardShot?.referenceVersionIds ?? []),
    ]);
    const segmentAssetIds = new Set(
      workspace.assetVersions
        .filter((version) => segmentVersionIds.has(version.id))
        .map((version) => version.assetId),
    );
    const namedAssets = new Set(boardShot?.assetNames ?? []);
    const segmentAssets = this.availableAssets(workspace).filter(
      (asset) => segmentAssetIds.has(asset.id) || namedAssets.has(asset.name),
    );
    const neighborSummary = (item: Segment | undefined) =>
      item
        ? { title: item.title, description: item.description, seconds: item.plannedSeconds }
        : null;
    const segmentIndex = workspace.segments.indexOf(selectedSegment);
    const segment = {
      id: selectedSegment.id,
      order: selectedSegment.order,
      number: selectedSegment.order + 1,
      totalSegments: workspace.segments.length,
      generationMode: mode,
      title: selectedSegment.title,
      description: selectedSegment.description,
      seconds: selectedSegment.plannedSeconds,
      startSeconds,
      endSeconds: startSeconds + selectedSegment.plannedSeconds,
      partIndex: selectedSegment.planSource?.partIndex,
      partCount: selectedSegment.planSource?.partCount,
      sourcePlanShot,
      references,
    };
    const storyboardGrid = this.storyboardGrid(
      references,
      sourcePlanShot?.shots,
      boardShot?.seconds,
    );
    // 禁止拼接故事板由系统保证，不依赖每个写法模板自己写。
    const modeRequirements = storyboardGrid
      ? `${MODE_REQUIREMENTS[mode]}\n图${storyboardGrid.number} 是宫格故事板，仅参考其镜头设计、动作节奏、景别和运镜，禁止直接拼接或复制故事板画面。`
      : MODE_REQUIREMENTS[mode];
    // brief、target_seconds 沿用视频级含义（全片创意与目标时长）；当前段用 shot_description、segment_seconds。
    const values = {
      ...this.context(workspace, segmentAssets),
      video_brief: workspace.video.brief,
      video_target_seconds:
        workspace.video.spec.targetSeconds === 'auto' ? '' : workspace.video.spec.targetSeconds,
      segment: JSON.stringify(segment),
      shot_description: selectedSegment.description,
      segment_seconds: selectedSegment.plannedSeconds,
      reference_assets: JSON.stringify(references),
      reference_audios: JSON.stringify(referenceAudios),
      generation_mode: mode,
      mode_requirements: modeRequirements,
      h3_format: H3_FORMATS[mode],
      storyboard_grid: JSON.stringify(storyboardGrid),
      segment_seconds_fixed: selectedSegment.plannedSeconds.toFixed(2),
      first_frame: JSON.stringify(mode === 'I2VA' || mode === 'FL2VA' ? references[first] : null),
      last_frame: JSON.stringify(mode === 'L2VA' || mode === 'FL2VA' ? references[last] : null),
    };
    values.context_json = JSON.stringify({
      ...JSON.parse(values.context_json),
      creative: selectedSegment.description,
      brief: selectedSegment.description,
      video_brief: workspace.video.brief,
      scope: 'current_segment_only',
      generation_mode: mode,
      mode_requirements: modeRequirements,
      input_manifest: {
        imageCount: references.length,
        images: references,
        firstFrame: mode === 'I2VA' || mode === 'FL2VA' ? (references[first] ?? null) : null,
        lastFrame: mode === 'L2VA' || mode === 'FL2VA' ? (references[last] ?? null) : null,
      },
      segment,
      // 前后段只作衔接参考，完整计划与内部版本编号不交给模型。
      neighbors: {
        previous: neighborSummary(workspace.segments[segmentIndex - 1]),
        next: neighborSummary(workspace.segments[segmentIndex + 1]),
      },
    });
    return {
      workspace,
      selectedSegment,
      mode,
      inputs,
      values,
      references,
      boardShot,
      voices,
      referenceAudios,
    };
  }

  /**
   * 本段写进提示词的参考音频：与提交时同一份推导规则，工作流不接收音频时为空。
   * subjectNumber 取说话角色第一张图片的编号，对应提示词中的 <Subject N>。
   */
  private promptVoices(
    input: { workflowId?: string; videoGeneration?: VideoGenerationTarget },
    workspace: ReturnType<ProjectService['workspace']>,
    segment: Segment,
    mode: Mode,
    references: readonly { number: number; assetVersionId: string }[],
  ) {
    const workflow = resolveStoredVideoSettings(
      this.db,
      workspace.video,
      workspace.project,
      input.videoGeneration ?? input.workflowId,
      mode,
    ).workflow;
    const voices = workflowAcceptsAudio(workflow)
      ? resolveSegmentVoices({
          mode,
          references: segment.references,
          voiceOverrides: segment.voiceOverrides,
          assets: workspace.assets,
          versions: workspace.assetVersions,
        }).voices
      : [];
    const referenceAudios = voices.map((voice) => {
      const subject = references.find(
        (reference) =>
          workspace.assetVersions.find((version) => version.id === reference.assetVersionId)
            ?.assetId === voice.speakerAssetId,
      );
      const speaker = workspace.assets.find((asset) => asset.id === voice.speakerAssetId);
      const voiceAsset = workspace.assets.find((asset) => asset.id === voice.voiceAssetId);
      return {
        audio: `<Audio ${voice.audioNumber}>`,
        audioNumber: voice.audioNumber,
        speaker: voice.speaker,
        subject: subject ? `<Subject ${subject.number}>` : '',
        subjectNumber: subject?.number ?? 0,
        name: speaker?.name ?? '',
        voiceDescription: voiceAsset?.description ?? '',
        language: voiceAsset?.voiceLanguage ?? '',
      };
    });
    return { voices, referenceAudios };
  }

  /**
   * 提交了宫格故事板时给出它的图片编号与格；时间线在采用后被改得无法解析时只保留编号，
   * 视频请求不因此中断，分镜图已按签名标记为需复核。
   */
  private storyboardGrid(
    references: readonly { number: number; inputRole: string }[],
    beats: { start: number; end: number; text: string }[] | undefined,
    seconds: number | undefined,
  ) {
    const storyboard = references.find((reference) => reference.inputRole === 'storyboard');
    if (!storyboard) return null;
    const parsed = panelsFromBeats(beats ?? [], seconds ?? 0);
    if (!parsed.ok) return { number: storyboard.number };
    return {
      number: storyboard.number,
      rows: parsed.rows,
      cols: parsed.cols,
      panels: parsed.panels,
    };
  }

  /**
   * 按视频工作流对应的模型写法编写最终提示词。
   */
  async generatePrompts(input: {
    videoId: string;
    segmentId: string;
    step: 'adapt';
    workflowId?: string;
    videoGeneration?: VideoGenerationTarget;
    direct?: boolean;
  }) {
    assert(input.step === 'adapt', 'INVALID_EXECUTION', '请选择适配为最终提示词。');
    const context = this.segmentPromptContext(input);
    const { workspace, selectedSegment, mode, inputs, values } = context;
    if (this.usesFixedH3(input, workspace, mode)) return this.writeFixedH3Prompt(context);
    const request = this.segmentPromptRequest(input, workspace, selectedSegment, mode, values);
    const scriptContent = JSON.stringify(this.latest(workspace.video.id, 'script')?.content);
    const messages = await attachVisionInputs(
      request.messages,
      inputs.map(
        (ref) =>
          workspace.assetVersions.find((version) => version.id === ref.assetVersionId)!.fileId,
      ),
      this.db,
      new MediaStore(this.db, ''),
    );
    const { provider, model } = this.model(workspace.project);
    const text = await this.llm.generate(provider, model, messages, {
      stage: '视频提示词编写',
      projectId: workspace.project.id,
      projectName: workspace.project.name,
      videoId: workspace.video.id,
      videoTitle: workspace.video.title,
      segmentId: selectedSegment.id,
      segmentTitle: selectedSegment.title,
      mode,
      template: { ...request.template, step: input.step },
    });
    const latestVideo = this.db.require<Video>('video', workspace.video.id);
    assert(
      JSON.stringify([
        latestVideo.brief,
        latestVideo.title,
        latestVideo.deletedAt,
        latestVideo.spec,
        latestVideo.visualStyle,
        latestVideo.videoWorkflowId,
        latestVideo.videoGeneration,
        latestVideo.videoGenerationByMode,
      ]) ===
        JSON.stringify([
          workspace.video.brief,
          workspace.video.title,
          workspace.video.deletedAt,
          workspace.video.spec,
          workspace.video.visualStyle,
          workspace.video.videoWorkflowId,
          workspace.video.videoGeneration,
          workspace.video.videoGenerationByMode,
        ]) &&
        this.db.require<Project>('project', workspace.project.id).revision ===
          workspace.project.revision &&
        JSON.stringify(this.latest(workspace.video.id, 'script')?.content) === scriptContent &&
        this.db.require<Segment>('segment', selectedSegment.id).revision ===
          selectedSegment.revision,
      'REVISION_CONFLICT',
      '生成过程中内容已修改，结果未覆盖当前编辑。',
    );
    // 按请求时的语言解析（H3 写法跟随设置，其他写法双语），生成期间改了设置也不会对不上。
    const parsed = parseGeneratedPrompts(text, request.language);
    return this.projects.saveSegment({
      ...selectedSegment,
      generationMode: mode,
      promptsForMode: mode,
      promptsVoiceSignature: voiceSignature(context.voices),
      prompts: mergeWrittenPrompts(selectedSegment.prompts, parsed),
    });
  }

  /** 视频工作流使用 H3 写法、且设置里关闭了 LLM 改写时，按固定规则转换。 */
  private usesFixedH3(
    input: { workflowId?: string; videoGeneration?: VideoGenerationTarget },
    workspace: ReturnType<AuthoringService['segmentPromptContext']>['workspace'],
    mode: Mode,
  ) {
    if (this.settings.h3UseLlm()) return false;
    const resolved = resolveStoredVideoSettings(
      this.db,
      workspace.video,
      workspace.project,
      input.videoGeneration ?? input.workflowId,
      mode,
    );
    return workflowAdapterId(resolved.workflow) === BUILTIN_ADAPTER_IDS.h3;
  }

  /**
   * 不经过 LLM，把分镜的画面和镜头时间线直接排成 H3 格式的中文提示词。
   * 英文版由翻译按钮另外生成；已有英文时标记为需要重新翻译。
   */
  private writeFixedH3Prompt(context: ReturnType<AuthoringService['segmentPromptContext']>) {
    const { selectedSegment, mode, references, boardShot, values, voices, referenceAudios } =
      context;
    const zh = writeH3FixedPrompt({
      mode,
      seconds: selectedSegment.plannedSeconds,
      // 没有分镜段的段落（持续镜头、旧版规划）把描述当作唯一的镜头。
      summary: boardShot?.description ?? '',
      beats: boardShot?.shots ?? [{ start: 0, text: selectedSegment.description }],
      ambience: boardShot?.ambience ?? '',
      visualStyle: String(values.visual_style ?? ''),
      references: references.map((reference) => ({
        number: reference.number,
        assetVersionId: reference.assetVersionId,
        inputRole: reference.inputRole,
        name: reference.name,
        ...('shot' in reference && reference.shot ? { shot: reference.shot } : {}),
        ...('retention' in reference && reference.retention
          ? { retention: reference.retention }
          : {}),
        summary:
          ('traits' in reference ? reference.traits : undefined) ??
          ('brief' in reference ? reference.brief : undefined) ??
          ('description' in reference ? reference.description : undefined) ??
          '',
      })),
      voices: referenceAudios.map((audio) => ({
        audioNumber: audio.audioNumber,
        subjectNumber: audio.subjectNumber,
        speaker: audio.speaker,
        description: audio.voiceDescription,
      })),
    });
    assert(
      this.db.require<Segment>('segment', selectedSegment.id).revision === selectedSegment.revision,
      'REVISION_CONFLICT',
      '生成过程中内容已修改，结果未覆盖当前编辑。',
    );
    return this.projects.saveSegment({
      ...selectedSegment,
      generationMode: mode,
      promptsForMode: mode,
      promptsVoiceSignature: voiceSignature(voices),
      prompts: {
        ...selectedSegment.prompts,
        zh,
        submitLanguage: 'zh',
        syncState: selectedSegment.prompts.en.trim() ? 'outdated' : 'synced',
      },
    });
  }

  private segmentPromptRequest(
    input: { workflowId?: string; videoGeneration?: VideoGenerationTarget; direct?: boolean },
    workspace: ReturnType<AuthoringService['segmentPromptContext']>['workspace'],
    selectedSegment: Segment,
    mode: Mode,
    values: PromptValues,
  ) {
    const resolved = resolveStoredVideoSettings(
      this.db,
      workspace.video,
      workspace.project,
      input.videoGeneration ?? input.workflowId,
      mode,
    );
    return buildRewriteRequest(this.db, {
      workflow: resolved.workflow,
      mode,
      values,
      description: input.direct
        ? this.segmentSource(selectedSegment, mode)
        : selectedSegment.prompts.description,
    });
  }

  /**
   * 交给写法改写的中文描述：“本段：简述”、“环境声：…”加逐镜头时间线，声音写在镜头文字里。
   * 衔接说明只给分镜看，不进入视频提示词。
   */
  private segmentSource(segment: Segment, mode: Mode): string {
    const shot = boardShotForSegment(this.db, segment);
    if (!shot) return segment.description;
    const text = (value: string) =>
      shotTextForModel(value, shot.referenceVersionIds, mode === 'Reference');
    return [
      `本段：${text(shot.description)}`,
      shot.ambience?.trim() ? `环境声：${text(shot.ambience)}` : '',
      beatsToTimelineText(shot.shots, text),
    ]
      .filter((line) => line.trim())
      .join('\n');
  }

  /** 未存入素材的图片创作也复用两阶段模板，只返回正文，不提前创建或修改素材记录。 */
  async generateImageCreationStage(input: {
    projectId: string;
    assetType: Asset['type'];
    name: string;
    stage: AssetTemplateStage;
    brief?: string;
    design?: string;
    prompt?: string;
    templateSelections?: Asset['templateSelections'];
    assetId?: string;
    draftRevision?: number;
    imageSize?: string;
  }): Promise<{ text: string; promptFormat?: 'complete' }> {
    const parsed = imageCreationStageSchema.safeParse(input);
    assert(parsed.success, 'INVALID_ASSET', '图片创作的类型或输入内容格式无效。');
    const requestInput = parsed.data;
    assert(
      requestInput.draftRevision === undefined || requestInput.assetId,
      'ASSET_REQUIRED',
      '校验最近编辑时需要指定素材。',
    );
    const project = this.db.require<Project>('project', requestInput.projectId);
    const savedAsset = requestInput.assetId
      ? this.db.require<Asset>('asset', requestInput.assetId)
      : undefined;
    assert(!savedAsset || savedAsset.projectId === project.id, 'PROJECT_MISMATCH');
    assert(!savedAsset?.deletedAt, 'ASSET_DELETED', '资产已删除。');
    const assetDrafts = new AssetDraftService(this.db);
    const draftState =
      savedAsset && requestInput.draftRevision !== undefined
        ? assetDrafts.readAsset({
            assetId: savedAsset.id,
            expectedRevision: requestInput.draftRevision,
          })
        : undefined;
    const contextAsset = draftState?.asset ?? savedAsset;
    assert(
      !contextAsset || contextAsset.type === requestInput.assetType,
      'ASSET_TEMPLATE_MISMATCH',
      '素材类型已改变，请重新读取当前编辑内容。',
    );
    const description = requestInput.brief ?? (contextAsset ? assetSummary(contextAsset) : '');
    const design = requestInput.design ?? contextAsset?.design ?? '';
    const templateSelections = Object.hasOwn(requestInput, 'templateSelections')
      ? requestInput.templateSelections
      : contextAsset?.templateSelections;
    assert(
      requestInput.stage !== 'design' || description.trim(),
      'EMPTY_ASSET_DESCRIPTION',
      '请先填写简单描述。',
    );
    assert(
      requestInput.stage !== 'imagePrompt' || design.trim(),
      'ASSET_DESIGN_REQUIRED',
      '请先填写或扩写画面描述。',
    );
    const templates = new AssetTemplateService(this.db);
    templates.validateSelections(
      requestInput.assetType,
      templateSelections,
      contextAsset?.templateSelections,
    );
    const request = templates.buildRequest({
      projectId: project.id,
      assetId: savedAsset?.id,
      assetType: requestInput.assetType,
      stage: requestInput.stage,
      purpose: requestInput.stage === 'imagePrompt' ? 'image-generation' : 'text-generation',
      imageSize: requestInput.imageSize,
      assetOverrides: {
        name: requestInput.name,
        type: requestInput.assetType,
        ...assetSummaryFields(requestInput.assetType, description),
        design,
        prompt: requestInput.prompt ?? contextAsset?.prompt ?? '',
        templateSelections,
      },
    });
    if (requestInput.stage === 'imagePrompt') {
      // 图片提示词仅填充固定模板，不再额外调用文字模型改写用户确认过的画面描述。
      const text = request.messages
        .map((message) => message.content.trim())
        .filter(Boolean)
        .join('\n\n');
      assert(text, 'EMPTY_PROMPT', '图片模板组装结果为空，请检查模板和画面描述。');
      assert(text.length <= 64000, 'GENERATION_TOO_LARGE', '图片提示词超过 64000 字符。');
      return { text, promptFormat: 'complete' };
    }
    const modelSelection = this.model(project);
    const text = await this.llm.generate(
      modelSelection.provider,
      modelSelection.model,
      request.messages,
      {
        stage: '图片创作 · 画面描述扩写',
        projectId: project.id,
        projectName: project.name,
        template: request.template,
      },
    );
    assert(
      typeof text === 'string' && text.trim(),
      'EMPTY_GENERATION',
      '模型没有返回正文，已有内容已保留。',
    );
    assert(text.length <= 64000, 'GENERATION_TOO_LARGE', '返回正文超过 64000 字符。');
    // 弹窗中的晚到结果也必须遵守修订边界；此接口不代替前端确认并写入最近编辑。
    assert(
      this.db.get<Project>('project', project.id)?.revision === project.revision &&
        (!savedAsset ||
          this.db.get<Asset>('asset', savedAsset.id)?.revision === savedAsset.revision) &&
        (!draftState ||
          assetDrafts.get({ assetId: draftState.draft.assetId }).revision ===
            draftState.draft.revision),
      'REVISION_CONFLICT',
      '编写期间项目或素材已修改，返回结果未覆盖编辑。',
    );
    return { text };
  }

  async generateAssetStage(input: {
    videoId?: string;
    assetId: string;
    stage: AssetTemplateStage;
    draftRevision?: number;
  }): Promise<Asset> {
    const assetDrafts = new AssetDraftService(this.db);
    const draftState =
      input.draftRevision === undefined
        ? undefined
        : assetDrafts.readAsset({ assetId: input.assetId, expectedRevision: input.draftRevision });
    const asset = draftState?.asset ?? this.db.require<Asset>('asset', input.assetId);
    assert(!asset.deletedAt && isDesignAsset(asset), 'INVALID_ASSET', '请选择角色、场景或道具。');
    if (input.videoId) {
      assert(
        isEpisodeAsset(asset, input.videoId),
        'VIDEO_MISMATCH',
        '请先将共享素材添加到本集再编辑。',
      );
    }
    const project = this.db.require<Project>('project', asset.projectId);
    const video = asset.videoId ? this.db.require<Video>('video', asset.videoId) : undefined;
    assert(!video || video.projectId === project.id, 'PROJECT_MISMATCH');
    assert(
      input.stage !== 'imagePrompt' || asset.design?.trim(),
      'ASSET_DESIGN_REQUIRED',
      '请先填写或生成美术设定。',
    );
    const templates = new AssetTemplateService(this.db);
    const request = templates.buildRequest({
      projectId: project.id,
      assetId: asset.id,
      stage: input.stage,
      ...(draftState ? { assetType: asset.type, assetOverrides: assetEditableContent(asset) } : {}),
    });
    const modelSelection = this.model(project);
    const text = await this.llm.generate(
      modelSelection.provider,
      modelSelection.model,
      request.messages,
      {
        stage: input.stage === 'design' ? '资产美术设计' : '资产图片提示词',
        projectId: project.id,
        videoId: video?.id,
        template: request.template,
      },
    );
    assert(
      typeof text === 'string' && text.trim(),
      'EMPTY_GENERATION',
      '模型没有返回正文，已有内容已保留。',
    );
    assert(
      text.length <= 64000,
      'GENERATION_TOO_LARGE',
      '返回正文超过 64000 字符，已有内容已保留。',
    );
    return this.db.transaction(() => {
      // 请求期间的编辑或项目设定变化均不能被较晚返回的模型结果覆盖。
      assert(
        this.db.require<Asset>('asset', asset.id).revision === asset.revision &&
          this.db.require<Project>('project', project.id).revision === project.revision &&
          (!video || this.db.require<Video>('video', video.id).revision === video.revision),
        'REVISION_CONFLICT',
        '编写期间资产或项目已修改，返回结果未覆盖编辑。',
      );
      if (draftState) {
        assert(
          assetDrafts.get({ assetId: asset.id }).revision === draftState.draft.revision,
          'REVISION_CONFLICT',
          '编写期间草稿已修改，返回结果未覆盖编辑。',
        );
      }
      const patch =
        input.stage === 'design'
          ? { design: text }
          : {
              prompt: text,
              promptFormat: 'complete' as const,
              promptDesignRevision: assetDesignSignature(asset.design),
            };
      const editedAsset = { ...asset, ...patch };
      // 共享编辑页的 AI 正文只回写 last edit；正式素材由图片采纳流程单独更新。
      const savedAsset = draftState
        ? assetWithDraft(
            asset,
            assetDrafts.save({
              assetId: asset.id,
              expectedRevision: draftState.draft.revision,
              content: assetEditableContent(editedAsset),
            }),
          )
        : (this.db.put('asset', asset.id, editedAsset, asset.revision).data as Asset);
      this.db.put(
        'asset_authoring_record',
        randomUUID(),
        {
          assetId: asset.id,
          projectId: project.id,
          stage: input.stage,
          templatePath: request.template.path,
          previousText: input.stage === 'design' ? (asset.design ?? '') : asset.prompt,
          generatedText: text,
          assetRevision: asset.revision,
          draftRevision: draftState?.draft.revision,
        },
        0,
        asset.id,
      );
      return savedAsset;
    });
  }

  async translate(input: { videoId: string; segmentId: string; from: 'zh' | 'en' }) {
    const w = this.projects.workspace(input.videoId),
      s = w.segments.find((s) => s.id === input.segmentId);
    assert(s, 'NOT_FOUND');
    const { provider, model } = this.model(w.project);
    const values = this.translationValues(w, s, input.from);
    const request = resolvePrompt(this.db, { operation: 'translate', videoId: w.video.id, values });
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: '提示词翻译',
      projectId: w.project.id,
      projectName: w.project.name,
      videoId: w.video.id,
      videoTitle: w.video.title,
      segmentId: s.id,
      segmentTitle: s.title,
      mode: s.generationMode,
      template: request.template,
    });
    assert(this.db.require<Segment>('segment', s.id).revision === s.revision, 'REVISION_CONFLICT');
    return this.projects.saveSegment({
      ...s,
      prompts: {
        ...s.prompts,
        [input.from === 'zh' ? 'en' : 'zh']: text,
        syncState: 'synced' as const,
      },
    });
  }
}

/**
 * 剧本是做规划时的前置材料，制作中分镜已经改过很多；重写一段时以当前分镜为准，
 * 不把剧本交给模型（{{script}} 和 context_json 里的剧本都去掉）。
 */
function withoutScript(values: PromptValues): PromptValues {
  const context = JSON.parse(String(values.context_json ?? '{}')) as Record<string, unknown>;
  delete context.script;
  return { ...values, script: '', context_json: JSON.stringify(context) };
}

/** 待重写分镜段的说明：标题、改写后的简述、时长、参考素材和现有镜头，引用标签还原成素材名。 */
function boardSegmentText(shot: BoardShot, assetNames: string[]): string {
  return [
    `标题：${shot.title}`,
    `简述：${plainShotText(shot.description)}`,
    `时长：${shot.seconds} 秒`,
    `参考素材：${assetNames.join('、') || '无'}`,
    '现有镜头：',
    beatsToTimelineText(shot.shots, plainShotText),
  ].join('\n');
}

/** 全片各分镜段当前的标题和简述（制作中的版本），标出正在重写的一段。 */
function boardOutlineText(board: BoardShot[], currentId: string): string {
  return board
    .map(
      (item, index) =>
        `${index + 1}. ${item.title}：${plainShotText(item.description)}${item.id === currentId ? '（本段）' : ''}`,
    )
    .join('\n');
}

/**
 * 剪辑可用的主线视频段：按段落顺序，跳过 B-roll。时长取采用视频的时长，还没采用时取计划时长；
 * 镜头取对应分镜段的镜头（引用标签还原成名称）。
 */
function editSegmentList(db: StudioDb, workspace: Workspace) {
  return workspace.segments
    .filter((segment) => {
      const shot = boardShotForSegment(db, segment);
      return shot?.roll !== 'b-roll';
    })
    .map((segment) => {
      const shot = boardShotForSegment(db, segment);
      const adopted = workspace.results.find((result) => result.id === segment.adoptedResultId);
      const seconds =
        adopted?.info?.durationSeconds ?? shot?.seconds ?? segment.plannedSeconds ?? 0;
      return {
        id: segment.id,
        title: segment.title,
        seconds: Math.round(seconds * 100) / 100,
        adopted: !!adopted,
        shots: (shot?.shots ?? []).map((beat) => ({
          start: beat.start,
          end: beat.end,
          text: plainShotText(beat.text),
        })),
      };
    });
}

/** 主线分镜段连同镜头文字，生成 B-roll 时用来保持角色声音和场景一致。 */
function mainBoardText(board: BoardShot[]): string {
  return board
    .map((item, index) =>
      [
        `${index + 1}. ${item.title}：${plainShotText(item.description)}`,
        ...item.shots.map((beat) => `   - ${plainShotText(beat.text)}`),
      ].join('\n'),
    )
    .join('\n');
}

/** 上一段最后一个镜头和下一段第一个镜头，重写时用来衔接。 */
function neighborShotsText(previous: BoardShot | undefined, next: BoardShot | undefined): string {
  const previousText = previous?.shots.at(-1)?.text;
  const nextText = next?.shots[0]?.text;
  return [
    `上一段最后一个镜头：${previousText ? plainShotText(previousText) : '（本段是第一段）'}`,
    `下一段第一个镜头：${nextText ? plainShotText(nextText) : '（本段是最后一段）'}`,
  ].join('\n');
}
