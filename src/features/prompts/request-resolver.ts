import { resolveStoredVideoSettings } from '../settings/video-settings';
import { createHash } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Workflow, type Mode } from '../../shared/domain';
import { MODE_REQUIREMENTS } from '../../shared/generation-modes';
import { PROMPT_DEFINITIONS, type PromptPairTemplate } from './catalog';
import { CONTINUOUS_LABELS } from './continuous-catalog';
import { PromptPresetService } from './preset-service';
import type { PromptOperation, PromptProfile } from './preset-types';
export type PromptValues = Record<string, string | number | boolean | null | undefined>;
export function resolveVideoRequest(
  db: StudioDb,
  input: {
    videoId: string;
    operation: PromptOperation;
    workflowId?: string;
    generationMode?: Mode;
    values: PromptValues;
    templateOverride?: PromptPairTemplate;
    profileOverride?: PromptProfile;
  },
) {
  const presets = new PromptPresetService(db),
    config = presets.getVideo(input.videoId),
    pair = input.templateOverride ?? config.bundle.operations[input.operation];
  assert(pair, 'INVALID_TEMPLATE');
  presets.validate(input.operation, pair, config.bundle);
  let workflowRevision: number | undefined;
  let guide = '',
    profileRevision: number | undefined,
    profileId: string | undefined;
  if (input.workflowId) {
    const w = db.require<Workflow>('workflow', input.workflowId);
    workflowRevision = w.revision;
    assert(w.enabled, 'WORKFLOW_DISABLED', '工作流已移除。');
    const video = db.require<import('../../shared/domain').Video>('video', input.videoId),
      project = db.require<import('../../shared/domain').Project>('project', video.projectId),
      effectiveProfileId =
        w.outputType === 'video'
          ? resolveStoredVideoSettings(db, video, project, input.workflowId).profileId
          : w.promptProfileId;
    const original = config.bundle.profiles.find((p) => p.id === effectiveProfileId),
      profile = input.profileOverride?.id === original?.id ? input.profileOverride : original;
    assert(
      profile && profile.outputType === w.outputType,
      'PROFILE_NOT_FOUND',
      '请为工作流选择兼容的提示词模型规范。',
    );
    assert(
      w.outputType === 'image' ||
        (input.generationMode &&
          w.modes.includes(input.generationMode) &&
          profile.modes.includes(input.generationMode)),
      'PROFILE_INCOMPATIBLE',
      '工作流或模型规范不支持本次生成类型。',
    );
    guide = profile.guides[w.outputType === 'image' ? 'image' : input.generationMode!] ?? '';
    assert(guide.trim(), 'PROFILE_NOT_FOUND', '模型规范缺少本次类型的写作要求。');
    profileRevision = profile.revision;
    profileId = profile.id;
  }
  const requirements =
    input.operation === 'continuous:plan'
      ? '只返回 JSON 对象：{"segments":[{"title":"段落名称","description":"本段具体画面、动作、运镜及与前后段衔接","seconds":8}]}。至少一个段落，每段 seconds 必须符合 workflow_limits 的最短、最长及可选时长；有 target_seconds 时所有段落时长之和必须等于该目标。'
      : input.operation === 'continuous:idea'
        ? '只返回中文的持续画面与运动描述正文。'
        : input.operation.startsWith('continuous:')
          ? '只返回 JSON 对象，包含 zh、en 两个非空字符串，分别为中文理解版本与可直接提交的英文提示词。'
          : ((PROMPT_DEFINITIONS as any)[input.operation]?.outputRequirements ?? '');
  const values = {
    ...input.values,
    model_guide: guide,
    generation_mode: input.generationMode ?? '',
    mode_requirements: input.generationMode ? MODE_REQUIREMENTS[input.generationMode] : '',
    output_requirements: requirements,
  };
  let budget = 2_000_000;
  const expand = (text: string) => {
    const result = text.replace(/\{\{([\s\S]*?)\}\}/g, (_, raw: string) => {
      const key = raw.trim(),
        value = (values as PromptValues)[key];
      assert(
        value !== undefined && value !== null,
        'MISSING_PLACEHOLDER_VALUE',
        `缺少模板变量：${key}`,
      );
      return String(value);
    });
    budget -= result.length;
    assert(budget >= 0, 'PROMPT_TOO_LARGE');
    return result;
  };
  const operationRevision = createHash('sha256')
    .update(
      JSON.stringify({
        pair,
        profileId,
        profileRevision,
        guide,
        workflowId: input.workflowId,
        workflowRevision,
      }),
    )
    .digest('hex');
  return {
    messages: [
      { role: 'system' as const, content: expand(pair.systemPrompt) },
      { role: 'user' as const, content: expand(pair.taskPrompt) },
    ],
    configRevision: config.revision,
    operationRevision,
    profileRevision,
    template: {
      key: input.operation,
      label:
        CONTINUOUS_LABELS[input.operation] ??
        (PROMPT_DEFINITIONS as any)[input.operation]?.label ??
        input.operation,
      revision: config.revision,
      customized:
        JSON.stringify(pair) !==
          JSON.stringify(
            presets.getVersion(config.sourcePresetVersionId).bundle.operations[input.operation],
          ) ||
        (!!profileId &&
          JSON.stringify(config.bundle.profiles.find((p) => p.id === profileId)) !==
            JSON.stringify(
              presets
                .getVersion(config.sourcePresetVersionId)
                .bundle.profiles.find((p) => p.id === profileId),
            )),
      sourcePresetVersionId: config.sourcePresetVersionId,
      operationRevision,
      profileId,
      profileRevision,
      productionMode: config.bundle.productionMode,
    },
  };
}
