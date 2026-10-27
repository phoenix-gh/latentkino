/**
 * 模型适配库：管理内置与用户适配器及其不可变版本。
 * 内置适配器只读，用户通过复制新建；每次保存产生新版本，已使用的版本始终可读。
 */
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert } from '../../shared/domain';
import { GENERATION_MODES } from '../../shared/generation-modes';
import {
  BUILTIN_ADAPTER_IDS,
  MIGRATED_H3_ADAPTER_ID,
  type AdapterOutputType,
  type PromptAdapter,
  type PromptAdapterListItem,
  type PromptAdapterVersion,
  type PromptPairText,
} from '../../shared/prompt-adapter';
import { builtinAdapters, type BuiltinAdapter } from './adapter-catalog';
import { ADAPTER_REWRITE_OPERATION_KEY, operationVariableKeys } from './operations';
import { validateTemplateText } from './template-runtime';
import type { PromptPairTemplate } from './catalog';

const ADAPTER_NAME_MAX_LENGTH = 100;
const REWRITE_VARIABLES = operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY);

type AdapterContent = Pick<PromptAdapterVersion, 'rewrites'>;

/** 第 4 期统一变量含义的一次性迁移标记。 */
const ADAPTER_VARIABLES_MIGRATION_ID = 'migration:adapter-variables-v1';

/**
 * 旧 H3 模板中 brief 表示当前段描述、target_seconds 表示当前段时长；第 4 期起两者都指全片。
 * 改写为 source_description 与 segment_seconds，保持模板原有含义。
 */
export function renameSegmentVariables(text: string): string {
  return text
    .replace(/\{\{\s*brief\s*\}\}/g, '{{source_description}}')
    .replace(/\{\{\s*target_seconds\s*\}\}/g, '{{segment_seconds}}');
}

function renameRewriteVariables(rewrites: PromptAdapterVersion['rewrites']) {
  return Object.fromEntries(
    Object.entries(rewrites).map(([mode, pair]) => [
      mode,
      pair && {
        systemPrompt: renameSegmentVariables(pair.systemPrompt),
        taskPrompt: renameSegmentVariables(pair.taskPrompt),
      },
    ]),
  ) as PromptAdapterVersion['rewrites'];
}

function versionId(adapterId: string, version: number) {
  return `${adapterId}:v${version}`;
}

/** 只保留改写模板；早期版本记录中的其他字段（如已移除的一步规范）不再复制。 */
function cloneRewrites(rewrites: PromptAdapterVersion['rewrites']) {
  return structuredClone(rewrites);
}

export class PromptAdapterService {
  constructor(private db: StudioDb) {}

  /**
   * 让数据库中的内置适配器与代码一致：缺少时创建；代码文字变化时追加新版本，旧版本保留；
   * 代码中已移除的内置适配器改为归档。之后把旧版全局 H3 自定义模板迁移为用户适配器。
   */
  private ensureBuiltins() {
    this.db.transaction(() => {
      const builtins = builtinAdapters();
      for (const builtin of builtins) this.syncBuiltin(builtin);
      const currentIds = new Set(builtins.map((builtin) => builtin.id));
      for (const stored of this.db.list<PromptAdapter>('prompt_adapter')) {
        if (stored.builtin && !stored.archived && !currentIds.has(stored.id))
          this.db.put('prompt_adapter', stored.id, { ...stored, archived: true }, stored.revision);
      }
      this.migrateLegacyH3Templates();
      this.migrateAdapterVariables();
    });
  }

  private syncBuiltin(builtin: BuiltinAdapter) {
    const { id, rewrites, ...metadata } = builtin;
    const stored = this.db.get<PromptAdapter>('prompt_adapter', id);
    const storedMetadata = stored && {
      name: stored.data.name,
      description: stored.data.description,
      outputType: stored.data.outputType,
      modes: stored.data.modes,
    };
    if (
      !stored ||
      stored.data.archived ||
      JSON.stringify(storedMetadata) !== JSON.stringify(metadata)
    )
      this.db.put('prompt_adapter', id, { ...metadata, builtin: true }, stored?.revision ?? 0);
    const latest = this.versions(id).at(-1);
    if (latest && JSON.stringify(latest.rewrites) === JSON.stringify(rewrites)) return;
    const version = (latest?.version ?? 0) + 1;
    this.db.put(
      'prompt_adapter_version',
      versionId(id, version),
      { adapterId: id, version, rewrites },
      0,
      id,
    );
  }

  /**
   * 旧版全局 h3:* 模板是用户自写的 H3 改写规范。迁移时复制内置 H3 适配器，
   * 把已自定义的生成类型替换为用户模板；原 preference 记录保留不删，迁移只做一次。
   */
  private migrateLegacyH3Templates() {
    if (this.db.get('prompt_adapter', MIGRATED_H3_ADAPTER_ID)) return;
    const customized = GENERATION_MODES.map(([mode]) => ({
      mode,
      row: this.db.get<PromptPairTemplate>('preference', `llm-template:h3:${mode}`),
    })).filter((entry) => entry.row);
    if (!customized.length) return;
    const builtin = this.versions(BUILTIN_ADAPTER_IDS.h3).at(-1)!;
    const rewrites = cloneRewrites(builtin.rewrites);
    for (const entry of customized) {
      rewrites[entry.mode] = {
        systemPrompt: renameSegmentVariables(entry.row!.data.systemPrompt),
        taskPrompt: renameSegmentVariables(entry.row!.data.taskPrompt),
      };
    }
    this.db.put(
      'prompt_adapter',
      MIGRATED_H3_ADAPTER_ID,
      {
        name: 'MiniMax H3（我的模板）',
        description: `由旧版全局 H3 模板迁移：${customized.map((entry) => entry.mode).join('、')} 使用你的模板，其余类型使用内置写法。`,
        outputType: 'video',
        modes: GENERATION_MODES.map(([mode]) => mode),
        builtin: false,
      },
      0,
    );
    this.db.put(
      'prompt_adapter_version',
      versionId(MIGRATED_H3_ADAPTER_ID, 1),
      { adapterId: MIGRATED_H3_ADAPTER_ID, version: 1, rewrites },
      0,
      MIGRATED_H3_ADAPTER_ID,
    );
  }

  /**
   * 一次性迁移：用户适配器最新版本中的旧变量改名后保存为新版本，旧版本保留。
   * 只执行一次，之后用户若有意使用 brief / target_seconds（全片含义）不会被再次改写。
   */
  private migrateAdapterVariables() {
    if (this.db.get('preference', ADAPTER_VARIABLES_MIGRATION_ID)) return;
    for (const adapter of this.db.list<PromptAdapter>('prompt_adapter')) {
      if (adapter.builtin) continue;
      const latest = this.versions(adapter.id).at(-1);
      if (!latest) continue;
      const rewrites = renameRewriteVariables(latest.rewrites);
      if (JSON.stringify(rewrites) === JSON.stringify(latest.rewrites)) continue;
      this.db.put(
        'prompt_adapter_version',
        versionId(adapter.id, latest.version + 1),
        { adapterId: adapter.id, version: latest.version + 1, rewrites },
        0,
        adapter.id,
      );
    }
    this.db.put('preference', ADAPTER_VARIABLES_MIGRATION_ID, { completed: true }, 0);
  }

  private versions(adapterId: string): PromptAdapterVersion[] {
    return this.db
      .list<PromptAdapterVersion>('prompt_adapter_version', adapterId)
      .sort((first, second) => first.version - second.version);
  }

  private item(adapterId: string): PromptAdapterListItem {
    return {
      ...this.db.require<PromptAdapter>('prompt_adapter', adapterId),
      versions: this.versions(adapterId),
    };
  }

  list(input: { outputType?: AdapterOutputType; includeArchived?: boolean } = {}) {
    this.ensureBuiltins();
    return this.db
      .list<PromptAdapter>('prompt_adapter')
      .filter(
        (adapter) =>
          (!input.outputType || adapter.outputType === input.outputType) &&
          (input.includeArchived || !adapter.archived),
      )
      .map((adapter) => ({ ...adapter, versions: this.versions(adapter.id) }));
  }

  get(input: { versionId: string }): { adapter: PromptAdapter; version: PromptAdapterVersion } {
    this.ensureBuiltins();
    const version = this.db.require<PromptAdapterVersion>(
      'prompt_adapter_version',
      input.versionId,
    );
    return {
      adapter: this.db.require<PromptAdapter>('prompt_adapter', version.adapterId),
      version,
    };
  }

  latestVersionId(adapterId: string): string | undefined {
    this.ensureBuiltins();
    return this.db.get('prompt_adapter', adapterId)
      ? this.versions(adapterId).at(-1)?.id
      : undefined;
  }

  /** 复制任一适配器版本为新的用户适配器；内置适配器只能通过复制修改。 */
  create(input: { sourceVersionId: string; name: string; description?: string }) {
    const source = this.get({ versionId: input.sourceVersionId });
    const name = this.validateName(input.name);
    const adapterId = randomUUID();
    return this.db.transaction(() => {
      this.db.put(
        'prompt_adapter',
        adapterId,
        {
          name,
          description: (input.description ?? source.adapter.description).slice(0, 2000),
          outputType: source.adapter.outputType,
          modes: source.adapter.modes,
          builtin: false,
        },
        0,
      );
      this.db.put(
        'prompt_adapter_version',
        versionId(adapterId, 1),
        { adapterId, version: 1, rewrites: cloneRewrites(source.version.rewrites) },
        0,
        adapterId,
      );
      return this.item(adapterId);
    });
  }

  saveVersion(
    input: AdapterContent & {
      adapterId: string;
      expectedRevision: number;
      name?: string;
      description?: string;
    },
  ) {
    this.ensureBuiltins();
    return this.db.transaction(() => {
      const adapter = this.db.require<PromptAdapter>('prompt_adapter', input.adapterId);
      assert(!adapter.builtin, 'BUILTIN_READONLY', '内置适配器只读，请复制后修改。');
      assert(!adapter.archived, 'ADAPTER_ARCHIVED', '适配器已归档，不能继续修改。');
      const content = this.validateContent(adapter, input);
      const latest = this.versions(adapter.id).at(-1)!;
      this.db.put(
        'prompt_adapter',
        adapter.id,
        {
          ...adapter,
          name: input.name === undefined ? adapter.name : this.validateName(input.name),
          description: (input.description ?? adapter.description).slice(0, 2000),
        },
        input.expectedRevision,
      );
      this.db.put(
        'prompt_adapter_version',
        versionId(adapter.id, latest.version + 1),
        { adapterId: adapter.id, version: latest.version + 1, ...content },
        0,
        adapter.id,
      );
      return this.item(adapter.id);
    });
  }

  archive(input: { adapterId: string; expectedRevision: number }) {
    this.ensureBuiltins();
    const adapter = this.db.require<PromptAdapter>('prompt_adapter', input.adapterId);
    assert(!adapter.builtin, 'BUILTIN_READONLY', '内置适配器不能归档。');
    this.db.put(
      'prompt_adapter',
      adapter.id,
      { ...adapter, archived: true },
      input.expectedRevision,
    );
    return this.item(adapter.id);
  }

  private validateName(name: unknown): string {
    assert(typeof name === 'string', 'INVALID_NAME', '请填写适配器名称。');
    const trimmed = name.trim();
    assert(
      trimmed.length > 0 && trimmed.length <= ADAPTER_NAME_MAX_LENGTH,
      'INVALID_NAME',
      '适配器名称须为 1 至 100 个字符。',
    );
    return trimmed;
  }

  /** 每个支持的生成类型都要有改写模板，避免生成时才发现缺失。 */
  private validateContent(adapter: PromptAdapter, content: AdapterContent): AdapterContent {
    assert(adapter.outputType === 'video', 'INVALID_ADAPTER', '当前只支持编辑视频适配器。');
    const rewrites: AdapterContent['rewrites'] = {};
    for (const mode of adapter.modes) {
      const rewrite: PromptPairText | undefined = content.rewrites?.[mode];
      assert(
        rewrite &&
          typeof rewrite.systemPrompt === 'string' &&
          typeof rewrite.taskPrompt === 'string' &&
          (rewrite.systemPrompt.trim() || rewrite.taskPrompt.trim()),
        'INVALID_ADAPTER',
        `请填写 ${mode} 的改写模板。`,
      );
      validateTemplateText(rewrite.systemPrompt, REWRITE_VARIABLES);
      validateTemplateText(rewrite.taskPrompt, REWRITE_VARIABLES);
      rewrites[mode] = { systemPrompt: rewrite.systemPrompt, taskPrompt: rewrite.taskPrompt };
    }
    return { rewrites };
  }
}
