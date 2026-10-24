import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Video } from '../../shared/domain';
import { getProductionFlow, type ProductionMode } from '../../shared/production-flows';
import { PROMPT_DEFINITIONS, type PromptPairTemplate } from './catalog';
import { PromptTemplateService } from './service';
import {
  CONTINUOUS_OPERATIONS,
  CONTINUOUS_VARIABLES,
  continuousDefaults,
  defaultProfiles,
} from './continuous-catalog';
import type {
  PromptOperation,
  PromptBundle,
  PromptPreset,
  PromptPresetVersion,
  VideoPromptConfig,
  PromptProfile,
} from './preset-types';
export class PromptPresetService {
  constructor(private db: StudioDb) {}
  private bundle(mode: ProductionMode): PromptBundle {
    const legacy = new PromptTemplateService(this.db),
      keys =
        mode === 'continuous'
          ? (['translate'] as const)
          : ([
              ...legacy.list().map((t) => t.key),
              ...legacy.list('h3').map((t) => t.key),
              'promptGeneration',
              'storyboardImage',
              'assetImage',
            ] as const);
    const operations: PromptBundle['operations'] =
      mode === 'continuous' ? continuousDefaults() : {};
    for (const key of keys) {
      const t = legacy.get(key);
      operations[key] = { systemPrompt: t.systemPrompt, taskPrompt: t.taskPrompt };
    }
    return { schemaVersion: 1, productionMode: mode, operations, profiles: defaultProfiles() };
  }
  private ensureBuiltins() {
    for (const mode of ['continuous', 'storyboard'] as const) {
      const id = `builtin:${mode}`,
        versionId = id + ':v1';
      if (!this.db.get('prompt_preset', id)) {
        this.db.transaction(() => {
          this.db.put(
            'prompt_preset',
            id,
            {
              name: mode === 'continuous' ? '持续镜头 · 默认' : '分镜制作 · 现有模板',
              description: '内置方案',
              builtin: true,
              productionMode: mode,
            },
            0,
          );
          this.db.put(
            'prompt_preset_version',
            versionId,
            { presetId: id, bundle: this.bundle(mode) },
            0,
            id,
          );
        });
      }
    }
  }
  list(mode?: ProductionMode) {
    this.ensureBuiltins();
    return this.db
      .list<PromptPreset>('prompt_preset')
      .filter((p) => !mode || p.productionMode === mode)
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
      const v = this.db.require<Video>('video', videoId),
        mode = getProductionFlow(v).mode;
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
      const version = this.getVersion(presetVersionId ?? `builtin:${mode}:v1`);
      assert(
        version.bundle.productionMode === mode,
        'PRESET_INCOMPATIBLE',
        '模板不适用于当前制作方式。',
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
  getVideo(videoId: string): VideoPromptConfig {
    const v = this.db.require<Video>('video', videoId),
      mode = getProductionFlow(v).mode;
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
            assetImage: PROMPT_DEFINITIONS.assetImage.defaults,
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
    return {
      id: `video-prompt:${videoId}`,
      revision: 0,
      createdAt: v.createdAt,
      updatedAt: v.updatedAt,
      videoId,
      sourcePresetVersionId: `builtin:${mode}:v1`,
      bundle: this.bundle(mode),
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
    const variables = operation.startsWith('continuous:')
      ? CONTINUOUS_VARIABLES
      : ((PROMPT_DEFINITIONS as any)[operation]?.variables.map((v: string[]) => v[0]) ?? []);
    assert(
      typeof pair.systemPrompt === 'string' &&
        typeof pair.taskPrompt === 'string' &&
        pair.systemPrompt.length <= 64000 &&
        pair.taskPrompt.length <= 64000,
      'INVALID_TEMPLATE',
    );
    assert(pair.systemPrompt.trim() || pair.taskPrompt.trim(), 'EMPTY_TEMPLATE', '模板不能为空。');
    for (const text of [pair.systemPrompt, pair.taskPrompt]) {
      const rest = text.replace(/\{\{([\s\S]*?)\}\}/g, (_, key: string) => {
        assert(variables.includes(key.trim()), 'UNKNOWN_PLACEHOLDER', `未知变量：${key}`);
        return '';
      });
      assert(!rest.includes('{{'), 'INVALID_PLACEHOLDER');
    }
  }
  saveOperation(input: {
    videoId: string;
    operation: PromptOperation;
    systemPrompt: string;
    taskPrompt: string;
    expectedRevision: number;
  }) {
    return this.db.transaction(() => {
      const c = this.getVideo(input.videoId),
        pair = { systemPrompt: input.systemPrompt, taskPrompt: input.taskPrompt };
      this.validate(input.operation, pair, c.bundle);
      return this.persist(
        c,
        { ...c.bundle, operations: { ...c.bundle.operations, [input.operation]: pair } },
        input.expectedRevision,
      );
    });
  }
  saveProfile(input: { videoId: string; profile: PromptProfile; expectedRevision: number }) {
    return this.db.transaction(() => {
      const c = this.getVideo(input.videoId),
        old = c.bundle.profiles.find((p) => p.id === input.profile.id);
      assert(old, 'PROFILE_NOT_FOUND');
      const p = input.profile;
      assert(
        p.outputType === old.outputType && p.modes.every((m) => old.modes.includes(m)),
        'PROFILE_INCOMPATIBLE',
      );
      assert(
        Object.values(p.guides).every((g) => typeof g === 'string' && g.length <= 64000),
        'INVALID_TEMPLATE',
      );
      const profile = {
        ...old,
        name: p.name.trim() || old.name,
        guides: p.guides,
        revision: old.revision + 1,
      };
      return this.persist(
        c,
        { ...c.bundle, profiles: c.bundle.profiles.map((p) => (p.id === old.id ? profile : p)) },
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
      const c = this.getVideo(input.videoId),
        name = input.name.trim();
      assert(name && name.length <= 100, 'INVALID_NAME', '请填写模板名称。');
      assert(c.revision === input.expectedRevision, 'REVISION_CONFLICT');
      assert(
        !this.list().some((p) => p.name.toLocaleLowerCase() === name.toLocaleLowerCase()),
        'PRESET_NAME_EXISTS',
        '模板名称已存在，请换一个名称。',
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
