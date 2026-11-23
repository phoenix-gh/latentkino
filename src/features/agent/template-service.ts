/**
 * 外部 agent 查看和编写创作方案模板的业务规则。
 *
 * 读取开放全部方案（内置方案可作为范例）；写入只允许自定义方案的模板，
 * 内置方案的模板由应用提供，不让外部 agent 覆盖。删除方案和重置模板不开放。
 */
import { z } from 'zod';
import { assert } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { getOperation } from '../prompts/operations';
import { parseCustomTemplatePath } from '../prompts/creative-scheme-store';
import type { CreativeSchemeService } from '../prompts/creative-scheme-service';
import type { PromptOverrideService } from '../prompts/overrides';
import { PromptTemplateService } from '../prompts/service';
import { GENERAL_SCHEME_ID } from '../prompts/scheme-catalog';
import { schemeOptions, schemeTemplatePath, templateCatalog } from '../prompts/scheme-templates';
import type { PromptOperation } from '../prompts/preset-types';

const schemeIdSchema = z.object({ schemeId: z.string().min(1) });
const pathSchema = z.object({ path: z.string().min(1).max(500) });
const templateTextSchema = z.object({
  systemPrompt: z.string().max(100_000),
  taskPrompt: z.string().max(100_000),
});

export class AgentTemplateService {
  constructor(
    private db: StudioDb,
    private overrides: PromptOverrideService,
    private schemes: CreativeSchemeService,
  ) {}

  listSchemes() {
    return schemeOptions(this.db).map((scheme) => ({
      id: scheme.id,
      name: scheme.name,
      description: scheme.description,
      custom: !!scheme.custom,
      revision: scheme.revision,
    }));
  }

  /**
   * 方案实际使用的全部模板。内置方案缺少的环节使用“通用”方案的模板，
   * 这里按实际生效的路径列出，agent 读到的就是生成时会用的内容。
   */
  getScheme(rawInput: { schemeId: string }) {
    const { schemeId } = schemeIdSchema.parse(rawInput);
    const catalog = templateCatalog(this.db);
    const scheme = catalog.schemes.find((item) => item.id === schemeId);
    assert(scheme, 'SCHEME_NOT_FOUND', '找不到这个创作方案。');
    const general = catalog.schemes.find((item) => item.id === GENERAL_SCHEME_ID)!;
    const custom = schemeId.startsWith('custom:scheme:');
    const candidates = custom ? scheme.operations : [...scheme.operations, ...general.operations];
    const ownOperations = new Set(scheme.operations.map((entry) => entry.operation));
    const seen = new Set<string>();
    const operations = candidates.flatMap((entry) => {
      if (seen.has(entry.operation)) return [];
      seen.add(entry.operation);
      const path = schemeTemplatePath(schemeId, entry.operation, this.db);
      return [
        {
          operation: entry.operation,
          label: getOperation(entry.operation)?.label ?? entry.label,
          family: entry.family,
          path,
          // 内置方案没有自己的这个环节，使用“通用”方案的模板。
          inherited: !ownOperations.has(entry.operation),
          customized: this.overrides.describe(path).customized,
        },
      ];
    });
    const option = this.listSchemes().find((item) => item.id === schemeId)!;
    return {
      ...option,
      editable: custom,
      operations,
      assets: scheme.assets,
    };
  }

  /** 模板当前内容、默认内容、可用占位符和输出格式约定。 */
  getTemplate(rawInput: { path: string }) {
    const { path } = pathSchema.parse(rawInput);
    const state = this.overrides.describe(path);
    const definition = getOperation(state.operation);
    return {
      path: state.path,
      name: state.name,
      operation: state.operation,
      editable: !!parseCustomTemplatePath(path),
      revision: state.revision,
      customized: state.customized,
      current: state.current,
      default: state.builtin,
      placeholders: (definition?.variables ?? []).map(([key, label]) => ({
        key,
        label,
        usage: `{{${key}}}`,
      })),
      outputContract: definition?.outputContract ?? '',
    };
  }

  /** 只允许写入自定义方案的模板；占位符和空模板由模板服务统一校验。 */
  saveTemplate(rawInput: {
    path: string;
    systemPrompt: string;
    taskPrompt: string;
    expectedRevision: number;
  }) {
    const input = pathSchema
      .extend(templateTextSchema.shape)
      .extend({ expectedRevision: z.number().int().min(0) })
      .parse(rawInput);
    assert(
      parseCustomTemplatePath(input.path),
      'TEMPLATE_READONLY',
      '只能修改自定义方案的模板。请先用 create_scheme 复制出新方案，再修改其中的模板。',
    );
    const saved = this.overrides.save(input);
    return {
      path: saved.path,
      revision: saved.revision,
      customized: saved.customized,
      outputRequirementsInserted: !!saved.outputRequirementsInserted,
    };
  }

  /** 用示例值渲染模板，保存前检查占位符是否正确、内容是否通顺。 */
  previewTemplate(rawInput: { path: string; systemPrompt: string; taskPrompt: string }) {
    const input = pathSchema.extend(templateTextSchema.shape).parse(rawInput);
    const operation = this.overrides.describe(input.path).operation;
    return new PromptTemplateService(this.db).preview({
      key: operation as PromptOperation,
      systemPrompt: input.systemPrompt,
      taskPrompt: input.taskPrompt,
    });
  }

  createScheme(rawInput: { name: string; sourceSchemeId: string }) {
    const input = z.object({ name: z.string(), sourceSchemeId: z.string().min(1) }).parse(rawInput);
    const scheme = this.schemes.create(input);
    return this.getScheme({ schemeId: scheme.id });
  }

  updateSchemeInfo(rawInput: {
    schemeId: string;
    name?: string;
    description?: string;
    expectedRevision: number;
  }) {
    const input = schemeIdSchema
      .extend({
        name: z.string().optional(),
        description: z.string().optional(),
        expectedRevision: z.number().int().min(0),
      })
      .parse(rawInput);
    assert(input.schemeId.startsWith('custom:scheme:'), 'SCHEME_READONLY', '内置方案不能修改。');
    const scheme = this.schemes.updateInfo(input);
    return {
      id: scheme.id,
      name: scheme.name,
      description: scheme.description,
      revision: scheme.revision,
    };
  }
}
