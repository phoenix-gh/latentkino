import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Asset, type Project, type Video } from '../../shared/domain';
import { assetSummary } from '../../shared/asset-content';
import { resolveVisualStyle } from '../../shared/visual-style';
import {
  ASSET_TEMPLATE_STAGES,
  ASSET_TEMPLATE_TYPES,
  type AssetTemplate,
  type AssetTemplateAssetType,
  type AssetTemplateListItem,
  type AssetTemplateSelection,
  type AssetTemplateStage,
  type AssetTemplateVersion,
} from '../../shared/asset-template';
import {
  ASSET_TEMPLATE_VARIABLES,
  BUILTIN_ASSET_TEMPLATES,
  assetStageOutputRequirements,
} from './asset-template-catalog';
import { renderTemplateTexts, validateTemplateText, type PromptValues } from './template-runtime';
import { buildTemplateEditorContext } from './placeholder-catalog';
import { builtinSchemeDirectory } from './scheme-catalog';
import type { PromptPresetVersion, VideoPromptConfig } from './preset-types';

const GENERAL_SCHEME_DIRECTORY = 'schemes/general';

type TemplateContent = { systemPrompt: string; taskPrompt: string };
type AssetTemplateContextInput = {
  projectId?: string;
  assetId?: string;
  assetType?: AssetTemplateAssetType;
  stage: AssetTemplateStage;
  assetOverrides?: Partial<
    Pick<
      Asset,
      'name' | 'type' | 'brief' | 'description' | 'design' | 'prompt' | 'templateSelections'
    >
  >;
};
type PreviewInput = AssetTemplateContextInput & TemplateContent & { mode: 'example' | 'current' };
const allowedVariables = ASSET_TEMPLATE_VARIABLES.map(([key]) => key);

/** 资产模板只管理固定版本和当前资产上下文，不修改旧视频套装或旧全局模板。 */
export class AssetTemplateService {
  constructor(private db: StudioDb) {}

  /**
   * 让内置模板与 src/prompts/builtin 中的文件一致：缺少时创建；名称或说明变化时更新；
   * 正文变化时追加新版本。已被资产固定使用的旧版本保留不变。
   */
  private ensureBuiltins() {
    this.db.transaction(() => {
      for (const builtin of BUILTIN_ASSET_TEMPLATES) {
        const { systemPrompt, taskPrompt } = builtin;
        // schemeDirectory 只在代码中用于按方案取模板，不写入数据库。
        const metadata = {
          name: builtin.name,
          description: builtin.description,
          assetType: builtin.assetType,
          stage: builtin.stage,
        };
        const stored = this.db.get<AssetTemplate>('asset_template', builtin.id);
        const metadataChanged =
          !stored ||
          stored.data.name !== metadata.name ||
          stored.data.description !== metadata.description ||
          stored.data.assetType !== metadata.assetType ||
          stored.data.stage !== metadata.stage;
        if (metadataChanged)
          this.db.put(
            'asset_template',
            builtin.id,
            { ...stored?.data, ...metadata, builtin: true },
            stored?.revision ?? 0,
          );
        const latest = this.db
          .list<AssetTemplateVersion>('asset_template_version', builtin.id)
          .sort((first, second) => first.version - second.version)
          .at(-1);
        if (latest && latest.systemPrompt === systemPrompt && latest.taskPrompt === taskPrompt)
          continue;
        const version = (latest?.version ?? 0) + 1;
        this.db.put(
          'asset_template_version',
          `${builtin.id}:v${version}`,
          { templateId: builtin.id, version, systemPrompt, taskPrompt },
          0,
          builtin.id,
        );
      }
    });
  }

  /**
   * 本集资产使用所属视频的创作方案，共享资产使用项目默认方案；
   * 方案没有对应模板（如用户另存的方案）时回退到内置“通用”方案。
   */
  private schemeAssetTemplateId(
    project: Project,
    asset: Asset | undefined,
    assetType: AssetTemplateAssetType,
    stage: AssetTemplateStage,
  ): string {
    const schemeId = asset?.videoId ? this.videoSchemeId(asset.videoId) : project.creativeSchemeId;
    const directory = builtinSchemeDirectory(schemeId) ?? GENERAL_SCHEME_DIRECTORY;
    const generalId = `builtin:asset:${assetType}:${stage}`;
    const isBaseTemplate = (template: (typeof BUILTIN_ASSET_TEMPLATES)[number]) =>
      template.assetType === assetType &&
      template.stage === stage &&
      template.id.split(':').length === generalId.split(':').length;
    return (
      BUILTIN_ASSET_TEMPLATES.find(
        (template) => template.schemeDirectory === directory && isBaseTemplate(template),
      )?.id ?? generalId
    );
  }

  private videoSchemeId(videoId: string): string | undefined {
    const config = this.db.get<VideoPromptConfig>('video_prompt_config', `video-prompt:${videoId}`);
    if (!config) return undefined;
    return this.db.get<PromptPresetVersion>(
      'prompt_preset_version',
      config.data.sourcePresetVersionId,
    )?.data.presetId;
  }

  private latestBuiltinVersionId(templateId: string): string {
    this.ensureBuiltins();
    const latest = this.db
      .list<AssetTemplateVersion>('asset_template_version', templateId)
      .sort((first, second) => first.version - second.version)
      .at(-1);
    assert(latest, 'NOT_FOUND', '内置资产模板缺失。');
    return latest.id;
  }

  private assertCategory(assetType: unknown, stage: unknown) {
    assert(
      ASSET_TEMPLATE_TYPES.includes(assetType as AssetTemplateAssetType),
      'INVALID_ASSET_TYPE',
      '请选择角色、场景或道具。',
    );
    assert(
      ASSET_TEMPLATE_STAGES.includes(stage as AssetTemplateStage),
      'INVALID_ASSET_STAGE',
      '请选择美术设计或图片提示词环节。',
    );
  }

  private validateContent(content: TemplateContent) {
    assert(
      typeof content.systemPrompt === 'string' && typeof content.taskPrompt === 'string',
      'INVALID_TEMPLATE',
    );
    assert(
      content.systemPrompt.trim() || content.taskPrompt.trim(),
      'EMPTY_TEMPLATE',
      '模板不能为空。',
    );
    validateTemplateText(content.systemPrompt, allowedVariables);
    validateTemplateText(content.taskPrompt, allowedVariables);
  }

  list(
    input: {
      assetType?: AssetTemplateAssetType;
      stage?: AssetTemplateStage;
      includeArchived?: boolean;
    } = {},
  ): AssetTemplateListItem[] {
    this.ensureBuiltins();
    if (input.assetType) this.assertCategory(input.assetType, input.stage ?? 'design');
    if (input.stage) this.assertCategory(input.assetType ?? 'character', input.stage);
    return this.db
      .list<AssetTemplate>('asset_template')
      .filter(
        (template) =>
          (!input.assetType || template.assetType === input.assetType) &&
          (!input.stage || template.stage === input.stage) &&
          (input.includeArchived || !template.archived),
      )
      .map((template) => ({
        ...template,
        versions: this.db
          .list<AssetTemplateVersion>('asset_template_version', template.id)
          .sort((first, second) => first.version - second.version),
      }));
  }

  get(input: { versionId: string }): AssetTemplateVersion {
    this.ensureBuiltins();
    return this.db.require<AssetTemplateVersion>('asset_template_version', input.versionId);
  }

  history(input: { assetId: string }) {
    this.db.require<Asset>('asset', input.assetId);
    return this.db.list<import('../../shared/asset-template').AssetAuthoringRecord>(
      'asset_authoring_record',
      input.assetId,
    );
  }

  private item(templateId: string): AssetTemplateListItem {
    const template = this.db.require<AssetTemplate>('asset_template', templateId);
    return {
      ...template,
      versions: this.db
        .list<AssetTemplateVersion>('asset_template_version', templateId)
        .sort((first, second) => first.version - second.version),
    };
  }

  create(
    input: TemplateContent & {
      name: string;
      description: string;
      assetType: AssetTemplateAssetType;
      stage: AssetTemplateStage;
    },
  ): AssetTemplateListItem {
    this.assertCategory(input.assetType, input.stage);
    this.validateContent(input);
    assert(
      typeof input.name === 'string' && input.name.trim() && input.name.length <= 200,
      'INVALID_NAME',
      '请填写不超过 200 字的模板名称。',
    );
    assert(
      typeof input.description === 'string' && input.description.length <= 4000,
      'INVALID_DESCRIPTION',
    );
    return this.db.transaction(() => {
      const templateId = randomUUID();
      this.db.put(
        'asset_template',
        templateId,
        {
          name: input.name.trim(),
          description: input.description,
          builtin: false,
          assetType: input.assetType,
          stage: input.stage,
        },
        0,
      );
      this.db.put(
        'asset_template_version',
        randomUUID(),
        { templateId, version: 1, systemPrompt: input.systemPrompt, taskPrompt: input.taskPrompt },
        0,
        templateId,
      );
      return this.item(templateId);
    });
  }

  saveVersion(
    input: TemplateContent & {
      templateId: string;
      expectedRevision: number;
      name: string;
      description: string;
    },
  ): AssetTemplateListItem {
    assert(
      Number.isInteger(input.expectedRevision) && input.expectedRevision > 0,
      'INVALID_REVISION',
    );
    this.validateContent(input);
    assert(
      typeof input.name === 'string' && input.name.trim() && input.name.length <= 200,
      'INVALID_NAME',
      '请填写模板名称。',
    );
    assert(
      typeof input.description === 'string' && input.description.length <= 4000,
      'INVALID_DESCRIPTION',
    );
    return this.db.transaction(() => {
      const template = this.item(input.templateId);
      assert(!template.builtin, 'BUILTIN_TEMPLATE', '内置模板只读，请先复制为自定义模板。');
      assert(!template.archived, 'ARCHIVED_TEMPLATE', '模板已归档，请复制已有版本继续编辑。');
      this.db.put(
        'asset_template',
        template.id,
        {
          ...template,
          versions: undefined,
          name: input.name.trim(),
          description: input.description,
        },
        input.expectedRevision,
      );
      this.db.put(
        'asset_template_version',
        randomUUID(),
        {
          templateId: template.id,
          version: (template.versions.at(-1)?.version ?? 0) + 1,
          systemPrompt: input.systemPrompt,
          taskPrompt: input.taskPrompt,
        },
        0,
        template.id,
      );
      return this.item(template.id);
    });
  }

  archive(input: { templateId: string; expectedRevision: number }) {
    assert(
      Number.isInteger(input.expectedRevision) && input.expectedRevision > 0,
      'INVALID_REVISION',
    );
    const template = this.db.require<AssetTemplate>('asset_template', input.templateId);
    assert(!template.builtin, 'BUILTIN_TEMPLATE', '内置模板不能归档。');
    return this.db.put(
      'asset_template',
      template.id,
      { ...template, archived: true },
      input.expectedRevision,
    ).data;
  }

  assertCompatible(
    versionId: string,
    assetType: AssetTemplateAssetType,
    stage: AssetTemplateStage,
    allowArchived = true,
  ) {
    this.assertCategory(assetType, stage);
    const version = this.get({ versionId });
    const template = this.db.require<AssetTemplate>('asset_template', version.templateId);
    assert(
      template.assetType === assetType && template.stage === stage,
      'ASSET_TEMPLATE_MISMATCH',
      '模板类型或环节与当前资产不匹配。',
    );
    assert(
      allowArchived || !template.archived,
      'ARCHIVED_TEMPLATE',
      '已归档模板不能用于新的选择。',
    );
    return { template, version };
  }

  validateSelections(
    assetType: Asset['type'],
    selections?: AssetTemplateSelection,
    previous?: AssetTemplateSelection,
  ) {
    if (!selections) return;
    assert(assetType !== 'frame', 'ASSET_TEMPLATE_MISMATCH', '镜头画面不使用资产模板。');
    assert(typeof selections === 'object' && !Array.isArray(selections), 'INVALID_TEMPLATE');
    for (const stage of Object.keys(selections)) {
      assert(ASSET_TEMPLATE_STAGES.includes(stage as AssetTemplateStage), 'INVALID_ASSET_STAGE');
      const versionId = selections[stage as AssetTemplateStage];
      if (versionId === undefined) continue;
      assert(typeof versionId === 'string' && !!versionId, 'INVALID_TEMPLATE');
      this.assertCompatible(
        versionId,
        assetType,
        stage as AssetTemplateStage,
        previous?.[stage as AssetTemplateStage] === versionId,
      );
    }
  }

  validateProjectDefaults(
    defaults: Project['assetTemplateDefaults'],
    previous?: Project['assetTemplateDefaults'],
  ) {
    if (!defaults) return;
    assert(typeof defaults === 'object' && !Array.isArray(defaults), 'INVALID_TEMPLATE');
    for (const assetType of Object.keys(defaults)) {
      this.assertCategory(assetType, 'design');
      this.validateSelections(
        assetType as AssetTemplateAssetType,
        defaults[assetType as AssetTemplateAssetType],
        previous?.[assetType as AssetTemplateAssetType],
      );
    }
  }

  resolve(input: AssetTemplateContextInput) {
    assert(input.projectId, 'PROJECT_REQUIRED', '请选择当前项目。');
    const project = this.db.require<Project>('project', input.projectId);
    const asset = input.assetId ? this.db.require<Asset>('asset', input.assetId) : undefined;
    assert(!asset || asset.projectId === project.id, 'PROJECT_MISMATCH');
    const assetType = input.assetType ?? input.assetOverrides?.type ?? asset?.type;
    this.assertCategory(assetType, input.stage);
    assert(
      !asset || (input.assetOverrides?.type ?? asset.type) === assetType,
      'ASSET_TEMPLATE_MISMATCH',
    );
    // 明确清空模板选择或切换资产类型时，不能把正式素材的旧模板重新带入草稿。
    const selections =
      input.assetOverrides && Object.hasOwn(input.assetOverrides, 'templateSelections')
        ? input.assetOverrides.templateSelections
        : asset && asset.type === assetType
          ? asset.templateSelections
          : undefined;
    const assetVersionId = selections?.[input.stage];
    const projectVersionId =
      project.assetTemplateDefaults?.[assetType as AssetTemplateAssetType]?.[input.stage];
    // 资产和项目都未选择时，使用所属创作方案内置模板的最新版本；修改内置文件后新资产即可使用新内容。
    const versionId =
      assetVersionId ??
      projectVersionId ??
      this.latestBuiltinVersionId(
        this.schemeAssetTemplateId(
          project,
          asset,
          assetType as AssetTemplateAssetType,
          input.stage,
        ),
      );
    const resolved = this.assertCompatible(
      versionId,
      assetType as AssetTemplateAssetType,
      input.stage,
    );
    return {
      ...resolved,
      source: assetVersionId
        ? ('asset' as const)
        : projectVersionId
          ? ('project' as const)
          : ('builtin' as const),
    };
  }

  setProjectDefault(input: {
    projectId: string;
    expectedRevision: number;
    assetType: AssetTemplateAssetType;
    stage: AssetTemplateStage;
    versionId?: string;
  }): Project {
    assert(
      Number.isInteger(input.expectedRevision) && input.expectedRevision > 0,
      'INVALID_REVISION',
    );
    assert(
      input.versionId === undefined || typeof input.versionId === 'string',
      'INVALID_TEMPLATE',
    );
    this.assertCategory(input.assetType, input.stage);
    const project = this.db.require<Project>('project', input.projectId);
    const versionId = input.versionId?.trim() || undefined;
    if (versionId) this.assertCompatible(versionId, input.assetType, input.stage, false);
    const assetTemplateDefaults = {
      ...project.assetTemplateDefaults,
      [input.assetType]: {
        ...project.assetTemplateDefaults?.[input.assetType],
        [input.stage]: versionId,
      },
    };
    return this.db.put(
      'project',
      project.id,
      { ...project, assetTemplateDefaults },
      input.expectedRevision,
    ).data;
  }

  private values(
    input: AssetTemplateContextInput,
    example = false,
    imageGeneration = false,
  ): PromptValues {
    assert(example || input.projectId, 'PROJECT_REQUIRED', '请选择当前项目。');
    const project = input.projectId
      ? this.db.require<Project>('project', input.projectId)
      : { id: '', name: '示例项目', description: '雨天的童话城市', style: '温暖水彩风格' };
    const savedAsset =
      !example && input.assetId ? this.db.require<Asset>('asset', input.assetId) : undefined;
    assert(!savedAsset || savedAsset.projectId === project.id, 'PROJECT_MISMATCH');
    const assetType =
      input.assetType ?? input.assetOverrides?.type ?? savedAsset?.type ?? 'character';
    this.assertCategory(assetType, input.stage);
    assert(
      !savedAsset || (input.assetOverrides?.type ?? savedAsset.type) === assetType,
      'ASSET_TEMPLATE_MISMATCH',
    );
    const asset = example
      ? {
          name: '示例资产',
          type: assetType,
          brief: '身穿黄色雨衣的短发女孩',
          description: assetType === 'scene' ? '林间的小木屋' : '红色封蜡的信封',
          design: '轮廓清晰，暖色调，保留主体辨识点。',
          prompt: '',
        }
      : { ...savedAsset, ...input.assetOverrides, type: assetType };
    const summary = assetSummary(asset);
    const video =
      imageGeneration && savedAsset?.videoId
        ? this.db.require<Video>('video', savedAsset.videoId)
        : undefined;
    // 本集生图继续使用视频风格；美术设定与模板预览仍使用项目的统一美术方向。
    const visualStyle = video ? resolveVisualStyle(video, project) : project.style;
    const context = {
      project: {
        name: project.name,
        background: project.description,
        style: visualStyle,
      },
      asset: {
        name: asset.name ?? '',
        type: assetType,
        description: summary,
        design: asset.design ?? '',
        prompt: asset.prompt ?? '',
      },
      stage: input.stage,
    };
    return {
      project_name: project.name,
      project_background: project.description,
      visual_style: context.project.style,
      asset_name: context.asset.name,
      asset_type: assetType,
      asset_description: summary,
      asset_design: context.asset.design,
      asset_prompt: context.asset.prompt,
      context_json: JSON.stringify(context, null, 2),
      character_json: JSON.stringify(assetType === 'character' ? context.asset : null, null, 2),
      output_requirements: assetStageOutputRequirements(input.stage),
    };
  }

  buildRequest(
    input: AssetTemplateContextInput & {
      templateOverride?: TemplateContent;
      purpose?: 'text-generation' | 'image-generation';
    },
  ) {
    assert(
      input.assetId || input.assetOverrides,
      'ASSET_REQUIRED',
      '请选择当前资产，或提供图片创作的当前编辑内容。',
    );
    const resolved = this.resolve(input);
    const pair = input.templateOverride ?? resolved.version;
    this.validateContent(pair);
    const values = this.values(input, false, input.purpose === 'image-generation');
    // 图片模型直接执行图像要求，不接收文字编写阶段的输出格式指令。
    if (input.purpose === 'image-generation') values.output_requirements = '';
    const [system, task] = renderTemplateTexts([pair.systemPrompt, pair.taskPrompt], values, {
      allowedVariables,
    });
    return {
      ...resolved,
      values,
      messages: [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: task },
      ],
      template: {
        key: `asset:${resolved.template.assetType}:${input.stage}`,
        label: resolved.template.name,
        revision: resolved.version.version,
        customized: !resolved.template.builtin,
        versionId: resolved.version.id,
      },
    };
  }

  preview(input: PreviewInput) {
    assert(input.mode === 'example' || input.mode === 'current', 'INVALID_PREVIEW');
    this.validateContent(input);
    const exampleValues = this.values(input, true);
    const currentAsset = input.assetId
      ? this.db.get<Asset>('asset', input.assetId)?.data
      : undefined;
    const compatibleAsset =
      currentAsset &&
      currentAsset.projectId === input.projectId &&
      (!input.assetType || (input.assetOverrides?.type ?? currentAsset.type) === input.assetType);
    const currentValues = compatibleAsset ? this.values(input) : undefined;
    const descriptors = buildTemplateEditorContext(
      `asset:${input.assetType ?? 'character'}:${input.stage}`,
      {
        allowedVariables,
        assetType: input.assetType,
        exampleValues,
        currentValues,
        unavailableReason: '未选择具体资产，当前值不可用。',
      },
    ).descriptors!;
    if (input.mode === 'current' && !currentValues)
      return {
        descriptors,
        messages: undefined,
        values: undefined,
        errors: ['未选择具体资产，当前值不可用。'],
      };
    const values = input.mode === 'example' ? exampleValues : currentValues!;
    const [system, task] = renderTemplateTexts([input.systemPrompt, input.taskPrompt], values, {
      allowedVariables,
    });
    return {
      descriptors,
      values,
      messages: [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: task },
      ],
      errors: [],
    };
  }
}
