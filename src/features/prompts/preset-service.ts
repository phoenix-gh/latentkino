import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Project, type Video } from '../../shared/domain';
import { getProductionFlow, type ProductionMode } from '../../shared/production-flows';
import { PROMPT_DEFINITIONS, PROMPT_KEYS, type PromptPairTemplate } from './catalog';
import { getOperation, operationVariableKeys } from './operations';
import { PromptTemplateService } from './service';
import { CONTINUOUS_OPERATIONS, continuousDefaults } from './continuous-catalog';
import type {
  PromptOperation,
  PromptBundle,
  PromptPreset,
  PromptPresetVersion,
  VideoPromptConfig,
} from './preset-types';
import { validateTemplateText } from './template-runtime';
import { GENERAL_SCHEME_ID, builtinSchemes, type BuiltinScheme } from './scheme-catalog';

/**
 * 创作方案包含两种制作方式的全部环节；视频副本只允许编辑与本视频制作方式相关的环节，翻译两者通用。
 */
function operationAppliesTo(mode: ProductionMode, operation: PromptOperation): boolean {
  const family = getOperation(operation)?.family;
  if (operation === 'translate') return true;
  return mode === 'continuous' ? family === 'continuous' : family === 'storyboard';
}

/**
 * 创作方案（界面名称；数据沿用 prompt_preset）：一整套创作环节模板。
 * 内置方案来自 src/prompts/builtin/schemes，用户可从视频副本另存新方案。
 */
export class PromptPresetService {
  constructor(private db: StudioDb) {}
  private ensureBuiltins() {
    this.db.transaction(() => {
      for (const mode of ['continuous', 'storyboard'] as const) this.archiveLegacyBuiltin(mode);
      for (const scheme of builtinSchemes()) this.syncBuiltinScheme(scheme);
    });
  }
  /** 第 3 期之前按制作方式区分的内置套装：已有数据库中保留供旧视频读取来源版本，但不再出现在列表中。 */
  private archiveLegacyBuiltin(mode: ProductionMode) {
    const id = `builtin:${mode}`;
    const stored = this.db.get<PromptPreset>('prompt_preset', id);
    if (stored && !stored.data.archived)
      this.db.put('prompt_preset', id, { ...stored.data, archived: true }, stored.revision);
  }
  /** 内置方案与文件保持一致：元信息变化时更新；模板内容变化时追加新版本，旧版本保留。 */
  private syncBuiltinScheme(scheme: BuiltinScheme) {
    const stored = this.db.get<PromptPreset>('prompt_preset', scheme.id);
    const metadata = {
      name: scheme.name,
      description: scheme.description,
      builtin: true,
      sourceDirectory: scheme.directory,
    };
    if (
      !stored ||
      stored.data.archived ||
      stored.data.name !== metadata.name ||
      stored.data.description !== metadata.description ||
      stored.data.sourceDirectory !== metadata.sourceDirectory
    )
      this.db.put('prompt_preset', scheme.id, metadata, stored?.revision ?? 0);
    const versions = this.versionsOf(scheme.id);
    const latest = versions.at(-1);
    if (latest && JSON.stringify(latest.bundle) === JSON.stringify(scheme.bundle)) return;
    this.db.put(
      'prompt_preset_version',
      `${scheme.id}:v${versions.length + 1}`,
      { presetId: scheme.id, bundle: scheme.bundle },
      0,
      scheme.id,
    );
  }
  private versionsOf(presetId: string): PromptPresetVersion[] {
    return this.db.list<PromptPresetVersion>('prompt_preset_version', presetId);
  }
  /** 方案的最新版本；用于新建视频与项目默认。 */
  latestVersionId(presetId: string): string | undefined {
    this.ensureBuiltins();
    return this.versionsOf(presetId).at(-1)?.id;
  }
  /** 列出可选的创作方案：未归档，且适用于指定制作方式（未限定制作方式的方案都适用）。 */
  list(mode?: ProductionMode) {
    this.ensureBuiltins();
    return this.db
      .list<PromptPreset>('prompt_preset')
      .filter((p) => !p.archived && (!mode || !p.productionMode || p.productionMode === mode))
      .map((p) => ({
        ...p,
        versions: this.db
          .list<PromptPresetVersion>('prompt_preset_version', p.id)
          .map((v) => ({ id: v.id, revision: v.revision })),
      }));
  }
  getVersion(id: string) {
    this.ensureBuiltins();
    return this.db.require<PromptPresetVersion>('prompt_preset_version', id);
  }
  initializeVideo(videoId: string, presetVersionId?: string): VideoPromptConfig {
    return this.db.transaction(() => {
      const v = this.db.require<Video>('video', videoId);
      const mode = getProductionFlow(v).mode;
      this.ensureBuiltins();
      const old = this.db.get<VideoPromptConfig>(
        'video_prompt_config',
        `video-prompt:${videoId}`,
      )?.data;
      if (old) {
        assert(
          !presetVersionId || old.sourcePresetVersionId === presetVersionId,
          'CONFIG_EXISTS',
          '视频已使用独立模板。',
        );
        return old;
      }
      const version = this.getVersion(presetVersionId ?? this.defaultVersionId(v));
      assert(
        !version.bundle.productionMode || version.bundle.productionMode === mode,
        'PRESET_INCOMPATIBLE',
        '创作方案不适用于当前制作方式。',
      );
      return this.db.put(
        'video_prompt_config',
        `video-prompt:${videoId}`,
        {
          videoId,
          sourcePresetVersionId: version.id,
          bundle:
            mode === 'continuous'
              ? {
                  ...structuredClone(version.bundle),
                  operations: {
                    'continuous:plan': continuousDefaults()['continuous:plan'],
                    ...version.bundle.operations,
                  },
                }
              : structuredClone(version.bundle),
        },
        0,
        videoId,
      ).data;
    });
  }
  /** 新建视频未指定方案时：项目默认方案的最新版本，否则内置“通用”方案。 */
  private defaultVersionId(video: Video): string {
    const project = this.db.require<Project>('project', video.projectId);
    const projectScheme = project.creativeSchemeId
      ? this.db.get<PromptPreset>('prompt_preset', project.creativeSchemeId)?.data
      : undefined;
    const mode = getProductionFlow(video).mode;
    const usable =
      projectScheme &&
      !projectScheme.archived &&
      (!projectScheme.productionMode || projectScheme.productionMode === mode);
    const versionId = usable ? this.latestVersionId(projectScheme.id) : undefined;
    return versionId ?? this.latestVersionId(GENERAL_SCHEME_ID)!;
  }
  /** 项目默认方案的边界校验：必须存在且未归档。 */
  assertSelectableScheme(presetId: string) {
    this.ensureBuiltins();
    const preset = this.db.get<PromptPreset>('prompt_preset', presetId)?.data;
    assert(preset && !preset.archived, 'PRESET_NOT_FOUND', '请选择可用的创作方案。');
  }
  getVideo(videoId: string): VideoPromptConfig {
    const v = this.db.require<Video>('video', videoId);
    const mode = getProductionFlow(v).mode;
    this.ensureBuiltins();
    const old = this.db.get<VideoPromptConfig>(
      'video_prompt_config',
      `video-prompt:${videoId}`,
    )?.data;
    if (old && mode === 'storyboard')
      return {
        ...old,
        bundle: {
          ...old.bundle,
          operations: {
            storyboardImage: PROMPT_DEFINITIONS.storyboardImage.defaults,
            promptGeneration: PROMPT_DEFINITIONS.promptGeneration.defaults,
            ...old.bundle.operations,
          },
        },
      };
    if (old)
      return mode === 'continuous'
        ? {
            ...old,
            bundle: {
              ...old.bundle,
              operations: {
                'continuous:plan': continuousDefaults()['continuous:plan'],
                ...old.bundle.operations,
              },
            },
          }
        : old;
    // 尚未创建副本的视频直接使用内置“通用”方案的最新版本。
    const versionId = this.latestVersionId(GENERAL_SCHEME_ID)!;
    return {
      id: `video-prompt:${videoId}`,
      revision: 0,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      videoId,
      sourcePresetVersionId: versionId,
      bundle: structuredClone(this.getVersion(versionId).bundle),
    };
  }
  private persist(current: VideoPromptConfig, bundle: PromptBundle, expectedRevision: number) {
    assert(current.revision === expectedRevision, 'REVISION_CONFLICT', '模板已修改，请重新打开。');
    let source = current.sourcePresetVersionId;
    if (current.revision === 0) {
      const presetId = randomUUID();
      this.db.put(
        'prompt_snapshot_origin',
        presetId,
        { videoId: current.videoId },
        0,
        current.videoId,
      );
      source = randomUUID();
      this.db.put(
        'prompt_preset_version',
        source,
        { presetId, bundle: structuredClone(current.bundle) },
        0,
        presetId,
      );
    }
    return this.db.put(
      'video_prompt_config',
      current.id,
      { videoId: current.videoId, sourcePresetVersionId: source, bundle },
      expectedRevision,
      current.videoId,
    ).data as VideoPromptConfig;
  }
  validate(operation: PromptOperation, pair: PromptPairTemplate, bundle: PromptBundle) {
    assert(
      Object.hasOwn(bundle.operations, operation),
      'INVALID_TEMPLATE',
      '此流程不包含该模板环节。',
    );
    const variables = operationVariableKeys(operation);
    validateTemplateText(pair.systemPrompt, variables);
    validateTemplateText(pair.taskPrompt, variables);
    assert(pair.systemPrompt.trim() || pair.taskPrompt.trim(), 'EMPTY_TEMPLATE', '模板不能为空。');
  }
  saveOperation(input: {
    videoId: string;
    operation: PromptOperation;
    systemPrompt: string;
    taskPrompt: string;
    expectedRevision: number;
  }) {
    return this.db.transaction(() => {
      const c = this.getVideo(input.videoId);
      const mode = getProductionFlow(this.db.require<Video>('video', input.videoId)).mode;
      assert(
        operationAppliesTo(mode, input.operation),
        'INVALID_TEMPLATE',
        '此制作方式不包含该模板环节。',
      );
      const pair = { systemPrompt: input.systemPrompt, taskPrompt: input.taskPrompt };
      this.validate(input.operation, pair, c.bundle);
      return this.persist(
        c,
        { ...c.bundle, operations: { ...c.bundle.operations, [input.operation]: pair } },
        input.expectedRevision,
      );
    });
  }
  saveAs(input: {
    videoId: string;
    name: string;
    description?: string;
    expectedRevision: number;
  }): PromptPresetVersion {
    return this.db.transaction(() => {
      const c = this.getVideo(input.videoId);
      const name = input.name.trim();
      assert(name && name.length <= 100, 'INVALID_NAME', '请填写方案名称。');
      assert(c.revision === input.expectedRevision, 'REVISION_CONFLICT');
      assert(
        !this.list().some((p) => p.name.toLocaleLowerCase() === name.toLocaleLowerCase()),
        'PRESET_NAME_EXISTS',
        '方案名称已存在，请换一个名称。',
      );
      const preset = this.db.put(
        'prompt_preset',
        randomUUID(),
        {
          name,
          description: (input.description ?? '').slice(0, 2000),
          builtin: false,
          productionMode: c.bundle.productionMode,
        },
        0,
      ).data;
      return this.db.put(
        'prompt_preset_version',
        randomUUID(),
        { presetId: preset.id, bundle: structuredClone(c.bundle) },
        0,
        preset.id,
      ).data;
    });
  }
}
