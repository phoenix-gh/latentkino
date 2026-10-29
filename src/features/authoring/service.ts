import { assetSummary, assetSummaryFields } from '../../shared/asset-content';
import { assetEditableContent, assetWithDraft } from '../../shared/asset-editing';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { resolveVisualStyle } from '../../shared/visual-style';
import {
  assertBoardPlanSource,
  boardShotForSegment,
  syncBoardSegments,
} from '../storyboard/plan-source';
import { extractedAssetsSchema, applyExtractedAssets } from '../assets/extraction';
import type { AssetResolution } from '../../shared/asset-extraction';
import { AssetService } from '../assets/service';
import { AssetDraftService } from '../assets/draft-service';
import { StoryboardService, storyboardImageNeedsReview } from '../storyboard/service';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { parseGeneratedPrompts } from './parse-prompts';
import { attachVisionInputs } from './vision-inputs';
import { MediaStore } from '../../storage/media-store';
import { H3_FORMATS } from '../prompts/h3-catalog';
import { assertModeInputs, modeReferences, MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { resolveKeyframes } from '../jobs/keyframes';
import { PromptTemplateService } from '../prompts/service';
import { resolvePrompt } from '../prompts/prompt-resolver';
import { assertRunStep, buildRewriteRequest } from '../prompts/adapter-runtime';
import type { PromptRunStep } from '../../shared/prompt-adapter';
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
import { authoringValues, characterInfoJson } from '../prompts/context';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { SettingsService } from '../settings/service';
import { LlmClient } from './llm-client';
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
} from '../../shared/domain';
import { planDurations } from '../workflows/compiler';
import {
  resolveShotMode,
  SHOT_MODES,
  shotModeIssue,
  workflowSupportsReference,
} from '../storyboard/shot-mode';
import { shotTextForModel } from '../storyboard/shot-text';
const shots = z
  .array(
    z.object({
      id: z.string().optional(),
      motionIntent: z.string().optional(),
      adoptedVersionId: z.string().optional(),
      referenceVersionIds: z.array(z.string()).optional(),
      title: z.string().min(1),
      description: z.string().min(1),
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
      })
      .strict()
      .optional(),
    assetId: z.string().min(1).optional(),
    draftRevision: z.number().int().nonnegative().optional(),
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
            .filter(
              (a) => !a.deletedAt && a.type !== 'frame' && (!a.videoId || a.videoId === v.id),
            );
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
          assert(s.description.trim(), 'EMPTY_PROMPT', `${label}：请填写镜头描述。`);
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
  private context(w: Workspace) {
    return authoringValues({
      creative: w.video.brief,
      spec: w.video.spec,
      style: resolveVisualStyle(w.video, w.project),
      script: this.latest(w.video.id, 'script')?.content,
      storyboard: this.latest(w.video.id, 'storyboard')?.content,
      assets: w.assets
        .filter((a) => !a.deletedAt && a.type !== 'frame')
        .map((a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          ...assetSummaryFields(a.type, assetSummary(a)),
          scope: a.videoId ? 'episode' : 'shared',
        })),
      projectName: w.project.name,
      videoTitle: w.video.title,
    });
  }
  private model(project: Project) {
    return this.settings.resolveModel(project.defaultModelRef);
  }

  private stagePromptValues(workspace: Workspace, stage: string) {
    // 规划分镜和视频段落都需要工作流的单次生成时长限制。
    const workflowId =
      stage === 'plan' || stage === 'storyboard'
        ? resolveStoredVideoSettings(this.db, workspace.video, workspace.project).workflowId
        : undefined;
    const workflow = workflowId ? this.db.require<Workflow>('workflow', workflowId) : undefined;
    const values = {
      ...this.context(workspace),
      workflow_limits: workflow
        ? JSON.stringify({
            maxSeconds: workflow.maxSeconds,
            minSeconds: workflow.minSeconds,
            durationOptions: workflow.durationOptions,
          })
        : '',
    };
    if (workflow)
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
    generationMode?: import('../../shared/domain').Mode;
  }) {
    const workspace = this.projects.workspace(input.videoId);
    let values: PromptValues;
    if (input.operation === 'promptGeneration') {
      assert(input.segmentId, 'SEGMENT_REQUIRED', '请选择当前段落后查看真实预览。');
      values = this.segmentPromptContext({
        videoId: input.videoId,
        segmentId: input.segmentId,
        generationMode: input.generationMode,
      }).values;
    } else if (input.operation === 'storyboardImage') {
      assert(input.shotId, 'SHOT_REQUIRED', '请选择具体分镜后查看真实预览。');
      const storyboard = new StoryboardService(
        this.db,
        this.projects,
        new AssetService(this.db, ''),
        this.settings,
        this.llm,
        {} as any,
      );
      values = storyboard.promptContext({ videoId: input.videoId, shotId: input.shotId }).values;
    } else if (input.operation === 'translate') {
      assert(input.segmentId, 'SEGMENT_REQUIRED', '请选择具体段落后查看真实预览。');
      const segment = workspace.segments.find((item) => item.id === input.segmentId);
      assert(segment, 'NOT_FOUND');
      const from = segment.prompts.submitLanguage;
      values = {
        ...this.context(workspace),
        source_prompt: segment.prompts[from],
        source_language: from === 'zh' ? '中文' : '英文',
        target_language: from === 'zh' ? '英文' : '中文',
      };
      values.context_json = JSON.stringify({
        ...JSON.parse(String(values.context_json)),
        sourcePrompt: values.source_prompt,
        sourceLanguage: values.source_language,
        targetLanguage: values.target_language,
      });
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
  async generate(input: { videoId: string; stage: Stage }): Promise<StageRevision> {
    const w = this.projects.workspace(input.videoId),
      index = STAGES.indexOf(input.stage);
    assert(index > 0 && index < 5, 'INVALID_STAGE');
    if (input.stage === 'script') assert(w.video.brief.trim(), 'EMPTY_BRIEF', '请先填写创意。');
    else if (input.stage !== 'plan')
      assert(
        String(this.latest(w.video.id, 'script')?.content ?? '').trim(),
        'INVALID_SCRIPT',
        '请先保存故事脚本。',
      );
    if (input.stage === 'plan')
      assert(
        resolveStoredVideoSettings(this.db, w.video, w.project).workflowId &&
          this.db.get<Workflow>(
            'workflow',
            resolveStoredVideoSettings(this.db, w.video, w.project).workflowId!,
          )?.data.enabled,
        'WORKFLOW_NOT_CONFIGURED',
        '请在视频设置、项目设置或全局默认中选择视频工作流。',
      );
    if (input.stage === 'plan') {
      const board = new StoryboardService(
        this.db,
        this.projects,
        new AssetService(this.db, ''),
        this.settings,
        this.llm,
        {} as any,
      ).get({ videoId: w.video.id }).shots;
      if (board.length) {
        assert(
          !board.some((s) => storyboardImageNeedsReview(s, w.video)),
          'STALE_IMAGE_SOURCE',
          '有分镜图片需要核对，请更新图片后再规划视频段落。',
        );
        const supportsReference = workflowSupportsReference(
          this.db.get<Workflow>(
            'workflow',
            resolveStoredVideoSettings(this.db, w.video, w.project).workflowId!,
          )?.data,
        );
        for (const [index, boardShot] of board.entries()) {
          const issue = shotModeIssue(resolveShotMode(boardShot, supportsReference), boardShot);
          assert(!issue, 'MISSING_INPUT', `镜头 ${index + 1}「${boardShot.title}」：${issue}`);
        }
        const content = shots.parse(board);
        const saved = this.save({ ...input, content });
        this.applyPlan(w.video.id, content);
        return saved;
      }
    }
    const beforeRevision = w.video.revision;
    const { provider, model } = this.model(w.project);
    const values = this.stagePromptValues(w, input.stage);
    const request = resolvePrompt(this.db, {
      operation: input.stage as 'script' | 'storyboard' | 'assets' | 'plan',
      videoId: w.video.id,
      values,
    });
    const text = await this.llm.generate(provider, model, request.messages, {
      stage: request.template.label,
      projectId: w.project.id,
      projectName: w.project.name,
      videoId: w.video.id,
      videoTitle: w.video.title,
      template: request.template,
    });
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
    const saved = this.save({ ...input, content });
    if (input.stage === 'plan' && shots.safeParse(content).success)
      this.applyPlan(w.video.id, shots.parse(content));
    return saved;
  }
  /**
   * 把规划内容写成视频段落。来自分镜段的内容按段增量同步（ADR-0002），
   * 不再按工作流时长自动切分；没有分镜段 ID 的旧版规划仍整体重建。
   */
  applyPlan(videoId: string, content: z.infer<typeof shots>) {
    if (content.every((shot) => shot.id)) {
      syncBoardSegments(this.db, videoId);
      return;
    }
    const w = this.projects.workspace(videoId),
      workflow = resolveStoredVideoSettings(this.db, w.video, w.project).workflowId
        ? this.db.require<Workflow>(
            'workflow',
            resolveStoredVideoSettings(this.db, w.video, w.project).workflowId!,
          )
        : undefined;
    assert(
      workflow,
      'WORKFLOW_NOT_CONFIGURED',
      '请在视频设置、项目设置或全局默认中选择视频工作流。',
    );
    const plan = this.latest(videoId, 'plan');
    this.db.transaction(() => {
      for (const s of w.segments) this.db.put('segment', s.id, { ...s, active: false }, s.revision);
      let order = 0;
      for (const [shotIndex, shot] of content.entries()) {
        const shotRecord = this.projects.newShot(videoId, shotIndex, shot.description);
        const durations = planDurations(shot.seconds, workflow);
        for (let i = 0; i < durations.length; i++) {
          let s = this.projects.newSegment(
            videoId,
            order++,
            shot.title + (durations.length > 1 ? ` · ${i + 1}/${durations.length}` : ''),
            durations[i],
            shot.description,
            shotRecord.id,
          );
          let refs: import('../../shared/domain').AssetRef[] = (shot.assetNames ?? [])
            .flatMap((name) => {
              const asset = w.assets.find((a) => a.name === name),
                version = asset
                  ? w.assetVersions.filter((v) => v.assetId === asset.id).at(-1)
                  : undefined;
              return version && asset
                ? [{ assetVersionId: version.id, role: asset.type, slot: 0 }]
                : [];
            })
            .map((r, slot) => ({ ...r, slot }));
          if (shot.referenceVersionIds?.length)
            refs = shot.referenceVersionIds.map((id, slot) => {
              const v = w.assetVersions.find((v) => v.id === id);
              assert(v, 'INVALID_SOURCE');
              return {
                assetVersionId: id,
                role: w.assets.find((a) => a.id === v.assetId)?.type ?? 'character',
                slot,
              };
            });
          if (shot.adoptedVersionId && i === 0) {
            assert(
              w.assetVersions.some((v) => v.id === shot.adoptedVersionId),
              'INVALID_SOURCE',
              '分镜图片已不可用。',
            );
            refs = [{ assetVersionId: shot.adoptedVersionId, role: 'first_frame', slot: 0 }];
          }
          s = {
            ...s,
            ...(shot.adoptedVersionId ? { generationMode: 'I2VA' as const } : {}),
            planSource: plan
              ? {
                  stageId: plan.id,
                  shotIndex,
                  partIndex: i,
                  partCount: durations.length,
                }
              : undefined,
            prompts: { zh: '', en: '', submitLanguage: 'en', syncState: 'synced' },
            references: refs,
          };
          this.db.put('segment', s.id, s, s.revision);
        }
      }
    });
  }
  private segmentPromptContext(input: {
    videoId: string;
    segmentId: string;
    generationMode?: import('../../shared/domain').Mode;
  }) {
    const workspace = this.projects.workspace(input.videoId);
    const selectedSegment = workspace.segments.find((segment) => segment.id === input.segmentId);
    assert(selectedSegment, 'NOT_FOUND');

    // 分镜段同步出的段落不需要先“规划段落”；旧版段落仍需要规划记录。
    const boardShot = boardShotForSegment(this.db, selectedSegment);
    assert(
      (boardShot || this.latest(workspace.video.id, 'plan')) && selectedSegment.description.trim(),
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
        ...assetSummaryFields(asset.type, assetSummary(asset)),
      };
    });
    const plan = this.latest(workspace.video.id, 'plan');
    const source = selectedSegment.planSource
      ? this.db.get<StageRevision>('stage', selectedSegment.planSource.stageId)?.data
      : undefined;
    const startSeconds = workspace.segments
      .filter((item) => item.order < selectedSegment.order)
      .reduce((sum, item) => sum + item.plannedSeconds, 0);
    const sourcePlanShot = boardShot
      ? {
          title: boardShot.title,
          description: shotTextForModel(
            boardShot.description,
            boardShot.referenceVersionIds,
            mode === 'Reference',
          ),
          motionIntent: shotTextForModel(
            boardShot.motionIntent,
            boardShot.referenceVersionIds,
            mode === 'Reference',
          ),
          seconds: boardShot.seconds,
        }
      : source && Array.isArray(source.content)
        ? source.content[selectedSegment.planSource!.shotIndex]
        : undefined;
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
    // brief、target_seconds 沿用视频级含义（全片创意与目标时长）；当前段用 shot_description、segment_seconds。
    const values = {
      ...this.context(workspace),
      video_brief: workspace.video.brief,
      video_target_seconds: workspace.video.spec.targetSeconds,
      segment: JSON.stringify(segment),
      shot_description: selectedSegment.description,
      segment_seconds: selectedSegment.plannedSeconds,
      reference_assets: JSON.stringify(references),
      generation_mode: mode,
      mode_requirements: MODE_REQUIREMENTS[mode],
      h3_format: H3_FORMATS[mode],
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
      mode_requirements: MODE_REQUIREMENTS[mode],
      input_manifest: {
        imageCount: references.length,
        images: references,
        firstFrame: mode === 'I2VA' || mode === 'FL2VA' ? (references[first] ?? null) : null,
        lastFrame: mode === 'L2VA' || mode === 'FL2VA' ? (references[last] ?? null) : null,
      },
      plan: plan?.content,
      segment,
      segments: workspace.segments.map((item) => ({
        id: item.id,
        order: item.order,
        title: item.title,
        description: item.description,
        seconds: item.plannedSeconds,
      })),
      sourceRevisions: {
        script: this.latest(workspace.video.id, 'script')?.id,
        storyboard: this.latest(workspace.video.id, 'storyboard')?.id,
        plan: plan?.id,
        sourcePlan: source?.id,
      },
    });
    return { workspace, selectedSegment, mode, inputs, values };
  }

  /**
   * 编写段落提示词，固定两步：
   * - describe：第一步，只写中文描述，保存到 prompts.description。
   * - adapt：第二步，按本次视频工作流对应的写法把中文描述改写为最终提示词；
   *   未指定工作流时使用视频设置中的视频工作流。
   */
  async generatePrompts(input: {
    videoId: string;
    segmentId: string;
    step: PromptRunStep;
    workflowId?: string;
    direct?: boolean;
  }) {
    assertRunStep(input.step);
    const { workspace, selectedSegment, mode, inputs, values } = this.segmentPromptContext(input);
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
      stage: input.step === 'describe' ? '本段中文描述' : 'H3 提示词编写',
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
      ]) ===
        JSON.stringify([
          workspace.video.brief,
          workspace.video.title,
          workspace.video.deletedAt,
          workspace.video.spec,
          workspace.video.visualStyle,
          workspace.video.videoWorkflowId,
        ]) &&
        this.db.require<Project>('project', workspace.project.id).revision ===
          workspace.project.revision &&
        JSON.stringify(this.latest(workspace.video.id, 'script')?.content) === scriptContent &&
        this.db.require<Segment>('segment', selectedSegment.id).revision ===
          selectedSegment.revision,
      'REVISION_CONFLICT',
      '生成过程中内容已修改，结果未覆盖当前编辑。',
    );
    if (input.step === 'describe')
      return this.projects.saveSegment({
        ...selectedSegment,
        prompts: { ...selectedSegment.prompts, description: text.trim() },
      });
    const parsed = parseGeneratedPrompts(text);
    return this.projects.saveSegment({
      ...selectedSegment,
      generationMode: mode,
      promptsForMode: mode,
      prompts: {
        ...selectedSegment.prompts,
        ...parsed,
        submitLanguage: parsed.zh ? selectedSegment.prompts.submitLanguage : 'en',
        syncState: parsed.zh ? 'synced' : 'outdated',
      },
    });
  }

  private segmentPromptRequest(
    input: { step: PromptRunStep; workflowId?: string; direct?: boolean },
    workspace: ReturnType<AuthoringService['segmentPromptContext']>['workspace'],
    selectedSegment: Segment,
    mode: Mode,
    values: PromptValues,
  ) {
    const videoId = workspace.video.id;
    if (input.step === 'describe')
      return resolvePrompt(this.db, { operation: 'promptGeneration', videoId, values });
    const workflowId =
      input.workflowId ??
      resolveStoredVideoSettings(this.db, workspace.video, workspace.project).workflowId;
    return buildRewriteRequest(this.db, {
      workflow: workflowId ? this.db.get<Workflow>('workflow', workflowId)?.data : undefined,
      mode,
      values,
      description: input.direct
        ? [
            selectedSegment.description,
            (() => {
              const shot = boardShotForSegment(this.db, selectedSegment);
              return shot
                ? shotTextForModel(
                    shot.motionIntent,
                    shot.referenceVersionIds,
                    mode === 'Reference',
                  )
                : '';
            })(),
          ]
            .filter(Boolean)
            .join('\n')
        : selectedSegment.prompts.description,
    });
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
    assert(!asset.deletedAt && asset.type !== 'frame', 'INVALID_ASSET', '请选择角色、场景或道具。');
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
    const values = {
      ...this.context(w),
      source_prompt: s.prompts[input.from],
      source_language: input.from === 'zh' ? '中文' : '英文',
      target_language: input.from === 'zh' ? '英文' : '中文',
    };
    values.context_json = JSON.stringify({
      ...JSON.parse(values.context_json),
      sourcePrompt: values.source_prompt,
      sourceLanguage: values.source_language,
      targetLanguage: values.target_language,
    });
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
