import { isEpisodeAsset } from '../../shared/asset-scope';
import { resolveVisualStyle } from '../../shared/visual-style';
import { boardPlanSignature, assertBoardPlanSource } from '../storyboard/plan-source';
import { applyExtractedAssets } from '../assets/extraction';
import type { AssetResolution } from '../../shared/asset-extraction';
import { AssetService } from '../assets/service';
import { StoryboardService, storyboardImageNeedsReview } from '../storyboard/service';
import { resolveStoredVideoSettings } from '../settings/video-settings';
import { parseGeneratedPrompts } from './parse-prompts';
import { attachVisionInputs } from './vision-inputs';
import { MediaStore } from '../../storage/media-store';
import { h3PromptKey, H3_FORMATS } from '../prompts/h3-catalog';
import { assertModeInputs, modeReferences, MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { resolveKeyframes } from '../jobs/keyframes';
import { PromptTemplateService } from '../prompts/service';
import { authoringValues } from '../prompts/context';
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
    }),
  )
  .min(1)
  .max(100);
const assetsSchema = z
  .array(
    z.object({
      name: z.string().min(1),
      type: z.enum(['character', 'scene', 'prop']),
      description: z.string(),
      prompt: z.string(),
    }),
  )
  .max(100);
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
          description: a.description,
          scope: a.videoId ? 'episode' : 'shared',
        })),
      projectName: w.project.name,
      videoTitle: w.video.title,
    });
  }
  private model(project: Project) {
    return this.settings.resolveModel(project.defaultModelRef);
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
        const content = shots.parse(board);
        const saved = this.save({ ...input, content });
        this.applyPlan(w.video.id, content);
        return saved;
      }
    }
    const beforeRevision = w.video.revision;
    const { provider, model } = this.model(w.project);
    const workflow =
      input.stage === 'plan'
        ? this.db.require<Workflow>(
            'workflow',
            resolveStoredVideoSettings(this.db, w.video, w.project).workflowId!,
          )
        : undefined;
    const values = {
      ...this.context(w),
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
    const request = this.prompts
      .forVideo(w.video.id)
      .request(input.stage as 'script' | 'storyboard' | 'assets' | 'plan', values);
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
  applyPlan(videoId: string, content: z.infer<typeof shots>) {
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
        const stableId = shot.id ? `production:${shot.id}` : undefined;
        const shotRecord = stableId
          ? (this.db.get<import('../../shared/domain').Shot>('shot', stableId)?.data ??
            this.db.put(
              'shot',
              stableId,
              {
                videoId,
                order: shotIndex,
                description: shot.description,
                motionIntent: shot.motionIntent ?? '',
              },
              0,
              videoId,
            ).data)
          : this.projects.newShot(videoId, shotIndex, shot.description);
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
          if (i > 0 && shot.id) refs = [];
          s = {
            ...s,
            ...(shot.adoptedVersionId || (i > 0 && shot.id)
              ? { generationMode: 'I2VA' as const }
              : shot.id
                ? { generationMode: 'T2VA' as const }
                : {}),
            planSource: plan
              ? {
                  ...(shot.id
                    ? {
                        boardShotId: shot.id,
                        boardSignature: boardPlanSignature(
                          this.db.require('board_shot', shot.id),
                          w.video,
                        ),
                        autoContinue: i > 0,
                      }
                    : {}),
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
  async generatePrompts(input: { videoId: string; segmentId: string }) {
    const w = this.projects.workspace(input.videoId),
      s = w.segments.find((s) => s.id === input.segmentId);
    assert(s, 'NOT_FOUND');

    assert(
      this.latest(w.video.id, 'plan') && s.description.trim(),
      'PLAN_REQUIRED',
      '请先规划段落并填写镜头描述。',
    );
    assertBoardPlanSource(this.db, s);
    const mode = s.generationMode ?? 'T2VA';
    assertModeInputs(mode, s.references);
    const inputs = modeReferences(mode, s.references),
      { first, last } = resolveKeyframes(inputs);
    const references = inputs.map((ref, index) => {
      const version = w.assetVersions.find((v) => v.id === ref.assetVersionId),
        asset = w.assets.find((a) => a.id === version?.assetId);
      assert(
        version && asset && version.projectId === w.project.id,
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
        description: asset.description,
      };
    });
    const plan = this.latest(w.video.id, 'plan'),
      source = s.planSource
        ? this.db.get<StageRevision>('stage', s.planSource.stageId)?.data
        : undefined;
    const startSeconds = w.segments
      .filter((item) => item.order < s.order)
      .reduce((sum, item) => sum + item.plannedSeconds, 0);
    const sourcePlanShot =
      source && Array.isArray(source.content) ? source.content[s.planSource!.shotIndex] : undefined;
    const segment = {
        id: s.id,
        order: s.order,
        number: s.order + 1,
        totalSegments: w.segments.length,
        generationMode: mode,
        title: s.title,
        description: s.description,
        seconds: s.plannedSeconds,
        startSeconds,
        endSeconds: startSeconds + s.plannedSeconds,
        partIndex: s.planSource?.partIndex,
        partCount: s.planSource?.partCount,
        sourcePlanShot,
        references,
      },
      values = {
        ...this.context(w),
        brief: s.description,
        video_brief: w.video.brief,
        target_seconds: s.plannedSeconds,
        video_target_seconds: w.video.spec.targetSeconds,
        segment: JSON.stringify(segment),
        shot_description: s.description,
        segment_seconds: s.plannedSeconds,
        reference_assets: JSON.stringify(references),
        generation_mode: mode,
        mode_requirements: MODE_REQUIREMENTS[mode],
        h3_format: H3_FORMATS[mode],
        segment_seconds_fixed: s.plannedSeconds.toFixed(2),
        first_frame: JSON.stringify(mode === 'I2VA' || mode === 'FL2VA' ? references[first] : null),
        last_frame: JSON.stringify(mode === 'L2VA' || mode === 'FL2VA' ? references[last] : null),
      };
    values.context_json = JSON.stringify({
      ...JSON.parse(values.context_json),
      creative: s.description,
      brief: s.description,
      video_brief: w.video.brief,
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
      segments: w.segments.map((item) => ({
        id: item.id,
        order: item.order,
        title: item.title,
        description: item.description,
        seconds: item.plannedSeconds,
      })),
      sourceRevisions: {
        script: this.latest(w.video.id, 'script')?.id,
        storyboard: this.latest(w.video.id, 'storyboard')?.id,
        plan: plan?.id,
        sourcePlan: source?.id,
      },
    });
    const request = this.prompts
      .forVideo(w.video.id)
      .request(
        resolveStoredVideoSettings(this.db, w.video, w.project).profileId === 'generic-video'
          ? 'promptGeneration'
          : h3PromptKey(mode),
        values,
      );
    const messages = await attachVisionInputs(
      request.messages,
      inputs.map(
        (ref) => w.assetVersions.find((version) => version.id === ref.assetVersionId)!.fileId,
      ),
      this.db,
      new MediaStore(this.db, ''),
    );
    const { provider, model } = this.model(w.project),
      text = await this.llm.generate(provider, model, messages, {
        stage: 'H3 提示词编写',
        projectId: w.project.id,
        projectName: w.project.name,
        videoId: w.video.id,
        videoTitle: w.video.title,
        segmentId: s.id,
        segmentTitle: s.title,
        mode,
        template: request.template,
      });
    assert(
      this.db.require<Video>('video', w.video.id).revision === w.video.revision &&
        this.db.require<Segment>('segment', s.id).revision === s.revision,
      'REVISION_CONFLICT',
      '生成过程中内容已修改，结果未覆盖当前编辑。',
    );
    const parsed = parseGeneratedPrompts(text);
    return this.projects.saveSegment({
      ...s,
      generationMode: mode,
      promptsForMode: mode,
      prompts: {
        ...s.prompts,
        ...parsed,
        submitLanguage: parsed.zh ? s.prompts.submitLanguage : 'en',
        syncState: parsed.zh ? 'synced' : 'outdated',
      },
    });
  }

  async generateAssetPrompt(input: { videoId: string; assetId: string }) {
    const w = this.projects.workspace(input.videoId),
      a = w.assets.find((a) => a.id === input.assetId);
    assert(
      a && isEpisodeAsset(a, w.video.id),
      'VIDEO_MISMATCH',
      '请先将共享素材添加到本集再编辑。',
    );
    const values = this.context(w);
    values.context_json = JSON.stringify({
      ...JSON.parse(values.context_json),
      asset: { name: a.name, type: a.type, description: a.description },
    });
    const request = this.prompts.forVideo(w.video.id).request('assetImage', values),
      { provider, model } = this.model(w.project),
      text = await this.llm.generate(provider, model, request.messages, {
        stage: '素材图片提示词',
        projectId: w.project.id,
        videoId: w.video.id,
        template: request.template,
      });
    assert(
      this.db.require<Asset>('asset', a.id).revision === a.revision &&
        this.db.require<Video>('video', w.video.id).revision === w.video.revision,
      'REVISION_CONFLICT',
      '编写期间内容已修改，返回结果未覆盖编辑。',
    );
    const pair = parseGeneratedPrompts(text);
    return this.db.put(
      'asset',
      a.id,
      { ...a, prompt: pair.zh || pair.en, promptEn: pair.en },
      a.revision,
    ).data as Asset;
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
    const request = this.prompts.forVideo(w.video.id).request('translate', values);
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
