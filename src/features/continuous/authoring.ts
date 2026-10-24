import { resolveVisualStyle } from '../../shared/visual-style';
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
} from '../../shared/domain';
import type { ProjectService } from '../projects/service';
import type { SettingsService } from '../settings/service';
import type { AssetService } from '../assets/service';
import type { LlmClient } from '../authoring/llm-client';
import { attachVisionInputs } from '../authoring/vision-inputs';
import { parseGeneratedPrompts } from '../authoring/parse-prompts';
import { resolveVideoRequest } from '../prompts/request-resolver';
import { PromptPresetService } from '../prompts/preset-service';
import type { PromptOperation, PromptProfile } from '../prompts/preset-types';
import type { PromptPairTemplate } from '../prompts/catalog';
export interface ContinuousAuthoringInput {
  videoId: string;
  operation: PromptOperation;
  segmentId?: string;
  workflowId?: string;
  templateOverride?: PromptPairTemplate;
  profileOverride?: PromptProfile;
}
export class ContinuousAuthoringService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private settings: SettingsService,
    private llm: LlmClient,
    private assets: AssetService,
    private presets = new PromptPresetService(db),
    private validateSource?: (s: Segment) => void,
  ) {}
  private context(input: ContinuousAuthoringInput) {
    const w = this.projects.workspace(input.videoId);
    assert(w.video.productionMode === 'continuous', 'INVALID_MODE');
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
    const s = input.segmentId ? w.segments.find((s) => s.id === input.segmentId) : w.segments[0];
    assert(s, 'NOT_FOUND');
    const isPlan = input.operation === 'continuous:plan';
    if (isPlan) assertPlanEditable(w);
    const isVideo = ['continuous:first', 'continuous:continue'].includes(input.operation),
      mode = isPlan
        ? (w.video.continuous?.firstMode ?? 'T2VA')
        : isVideo
          ? (s.generationMode ?? w.video.continuous?.firstMode ?? 'T2VA')
          : undefined;
    if (isVideo)
      assert(
        mode === 'T2VA' || mode === 'I2VA',
        'INVALID_MODE',
        '持续镜头当前支持文生首段或首帧图生。',
      );
    if (input.operation === 'continuous:first')
      assert(
        s.order === 0 && !s.continuationSource,
        'INVALID_OPERATION',
        '首段与续接使用各自的模板环节。',
      );
    if (input.operation === 'continuous:continue') {
      assert(s.continuationSource, 'SOURCE_REQUIRED');
      assert(this.validateSource, 'SOURCE_REQUIRED');
      this.validateSource(s);
    }
    const workflowId =
      input.operation === 'continuous:idea'
        ? undefined
        : (input.workflowId ??
          (input.operation === 'continuous:image'
            ? w.project.imageWorkflowId
            : resolveStoredVideoSettings(this.db, w.video, w.project).workflowId));
    if (isVideo || isPlan || input.operation === 'continuous:image')
      assert(workflowId, 'WORKFLOW_NOT_CONFIGURED', '请为当前操作选择工作流。');
    const workflow = workflowId
      ? this.db.require<import('../../shared/domain').Workflow>('workflow', workflowId)
      : undefined;
    const refs = isVideo && mode === 'I2VA' ? s.references : [],
      files = refs.map((ref) => {
        const version = this.db.require<AssetVersion>('asset_version', ref.assetVersionId);
        assert(version.projectId === w.project.id, 'PROJECT_MISMATCH');
        return version.fileId;
      });
    if (isVideo && mode === 'I2VA') assert(files.length > 0, 'MISSING_INPUT', '请先选择起始帧。');
    const duration = w.segments.reduce(
        (n, s) =>
          n + (s.adoptedSelection ? (s.adoptedSelection.outUs - s.adoptedSelection.inUs) / 1e6 : 0),
        0,
      ),
      previous = s.continuationSource
        ? w.segments.find((p) => p.id === s.continuationSource!.segmentId)
        : undefined;
    const data = {
      generation_plan: w.segments
        .filter((s) => s.continuousPlanned)
        .map((s) => ({
          index: s.order + 1,
          title: s.title,
          description: s.description,
          seconds: s.plannedSeconds,
        })),
      segment_index: s.order + 1,
      workflow_limits: workflow
        ? {
            minSeconds: workflow.minSeconds ?? 1,
            maxSeconds: workflow.maxSeconds,
            durationOptions: workflow.durationOptions,
          }
        : null,
      creative: w.video.brief,
      motion_intent: w.video.continuous?.motionIntent ?? '',
      shot_description: s.description || w.video.brief,
      segment_seconds: s.plannedSeconds,
      adopted_seconds: duration,
      target_seconds: w.video.continuous?.targetSeconds ?? '',
      generation_mode: mode ?? '',
      reference_assets: refs,
      first_frame: refs[0] ?? null,
      previous_prompt: previous?.prompts[previous.prompts.submitLanguage] ?? '',
      source_frame: s.continuationSource ?? null,
      visual_style: resolveVisualStyle(w.video, w.project),
      aspect_ratio: w.video.spec.aspectRatio,
    };
    const values = Object.fromEntries(
      Object.entries(data).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : v]),
    );
    const request = resolveVideoRequest(this.db, {
      ...input,
      workflowId,
      generationMode: mode,
      values: { ...values, context_json: JSON.stringify(data) },
    });
    return { w, s, files, request, mode, workflow, fingerprint: planFingerprint(w) };
  }
  async preview(input: ContinuousAuthoringInput) {
    const c = this.context(input);
    return {
      ...c.request,
      messages: await attachVisionInputs(c.request.messages, c.files, this.db, this.assets.media),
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
      template: before.request.template,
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
      (input.operation === 'continuous:plan' && fresh.fingerprint !== before.fingerprint)
    )
      return { applied: false, content: text, reason: '模板或当前内容已变化；原始响应已保留。' };
    let content: unknown = text,
      segmentRevision: number | undefined;
    if (input.operation === 'continuous:plan') {
      const plan = parseContinuousPlan(
        text,
        fresh.workflow!,
        fresh.w.video.continuous?.targetSeconds,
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
      const pair = parseGeneratedPrompts(text);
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
          prompts: {
            ...fresh.s.prompts,
            ...pair,
            submitLanguage: pair.zh ? fresh.s.prompts.submitLanguage : 'en',
            syncState: 'synced',
          },
        }).revision;
      }
    }
    this.db.put('authoring_response', record.id, { ...record, applied: true }, record.revision);
    return { applied: true, content, segmentRevision };
  }
}
