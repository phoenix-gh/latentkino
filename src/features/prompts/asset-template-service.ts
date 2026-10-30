/**
 * 资产模板（角色、场景、道具的美术设定与图片提示词，ADR-0003）。
 *
 * 模板来自资产所属创作方案的固定目录，可被自定义覆盖；资产只能选择方案提供的展示方式变体
 * （如角色全身、头像），选择记录内置模板编号。没有版本、项目默认值或用户新建模板。
 */
import { parseCustomTemplatePath } from './creative-scheme-store';
import type { StudioDb } from '../../storage/database';
import { assert, type Asset, type Project, type Video } from '../../shared/domain';
import { assetSummary } from '../../shared/asset-content';
import { characterInfoJson } from './context';
import { resolveVisualStyle } from '../../shared/visual-style';
import {
  ASSET_TEMPLATE_STAGES,
  ASSET_TEMPLATE_TYPES,
  type AssetTemplateAssetType,
  type AssetTemplateSelection,
  type AssetTemplateStage,
} from '../../shared/asset-template';
import { ASSET_TEMPLATE_VARIABLES, assetStageOutputRequirements } from './asset-template-catalog';
import { renderTemplateTexts, type PromptValues } from './template-runtime';
import { effectiveTemplate, validateTemplate } from './overrides';
import {
  schemeAssetTemplates,
  schemeOptions,
  videoSchemeId,
  type AssetTemplateOption,
} from './scheme-templates';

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
const allowedVariables = ASSET_TEMPLATE_VARIABLES.map(([key]) => key);

/** 全部方案中的内置资产模板，用于校验选择；不同方案的同一变体编号不同。 */
function knownAssetTemplates(db: StudioDb) {
  return new Map(
    schemeOptions(db)
      .flatMap((scheme) => schemeAssetTemplates(scheme.id, db))
      .map((option) => [option.templateId, option] as const),
  );
}

/** 旧记录中的选择是版本编号（内置为“模板编号:vN”），按其模板编号继续使用；其他值忽略。 */
function selectionTemplateId(selection: string | undefined) {
  return selection?.replace(/:v\d+$/, '');
}

export class AssetTemplateService {
  constructor(private db: StudioDb) {}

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

  /** 本集资产使用所属视频的创作方案，共享资产与未存入的创作使用项目默认方案。 */
  private schemeId(project: Project, asset?: Pick<Asset, 'videoId'>) {
    if (asset?.videoId) return videoSchemeId(this.db, asset.videoId);
    return project.creativeSchemeId;
  }

  /** 可选的展示方式：资产所属方案中该类型与环节的内置模板，基础模板排在最前。 */
  options(input: {
    projectId: string;
    assetId?: string;
    videoId?: string;
    assetType: AssetTemplateAssetType;
    stage: AssetTemplateStage;
  }): AssetTemplateOption[] {
    this.assertCategory(input.assetType, input.stage);
    const project = this.db.require<Project>('project', input.projectId);
    const asset = input.assetId ? this.db.get<Asset>('asset', input.assetId)?.data : undefined;
    const schemeId = this.schemeId(project, asset ?? { videoId: input.videoId });
    return schemeAssetTemplates(schemeId, this.db)
      .filter((option) => option.assetType === input.assetType && option.stage === input.stage)
      .sort((first, second) => Number(second.base) - Number(first.base));
  }

  /**
   * 选择只能是内置模板编号（旧版本编号按模板编号识别）；与原值相同的选择原样保留。
   */
  validateSelections(
    assetType: Asset['type'],
    selections?: AssetTemplateSelection,
    previous?: AssetTemplateSelection,
  ) {
    if (!selections) return;
    assert(assetType !== 'frame', 'ASSET_TEMPLATE_MISMATCH', '镜头画面不使用资产模板。');
    assert(typeof selections === 'object' && !Array.isArray(selections), 'INVALID_TEMPLATE');
    const known = knownAssetTemplates(this.db);
    for (const stage of Object.keys(selections)) {
      assert(ASSET_TEMPLATE_STAGES.includes(stage as AssetTemplateStage), 'INVALID_ASSET_STAGE');
      const templateId = selections[stage as AssetTemplateStage];
      if (templateId === undefined || previous?.[stage as AssetTemplateStage] === templateId)
        continue;
      // 旧记录中的版本编号按其模板编号校验，与读取规则一致。
      const option = known.get(selectionTemplateId(templateId)!);
      assert(
        option && option.assetType === assetType && option.stage === stage,
        'ASSET_TEMPLATE_MISMATCH',
        '模板类型或环节与当前资产不匹配。',
      );
    }
  }

  /** 本次使用的模板：资产选择的展示方式 → 方案的基础模板；内容为自定义或内置文件。 */
  resolve(input: AssetTemplateContextInput) {
    assert(input.projectId, 'PROJECT_REQUIRED', '请选择当前项目。');
    const project = this.db.require<Project>('project', input.projectId);
    const asset = input.assetId ? this.db.require<Asset>('asset', input.assetId) : undefined;
    assert(!asset || asset.projectId === project.id, 'PROJECT_MISMATCH');
    const assetType = (input.assetType ??
      input.assetOverrides?.type ??
      asset?.type) as AssetTemplateAssetType;
    this.assertCategory(assetType, input.stage);
    assert(
      !asset || (input.assetOverrides?.type ?? asset.type) === assetType,
      'ASSET_TEMPLATE_MISMATCH',
    );
    // 明确清空模板选择或切换资产类型时，不能把正式素材的旧选择重新带入草稿。
    const selections =
      input.assetOverrides && Object.hasOwn(input.assetOverrides, 'templateSelections')
        ? input.assetOverrides.templateSelections
        : asset && asset.type === assetType
          ? asset.templateSelections
          : undefined;
    const options = this.options({
      projectId: project.id,
      assetId: asset?.id,
      assetType,
      stage: input.stage,
    });
    assert(options.length, 'TEMPLATE_NOT_FOUND', '内置资产模板缺失。');
    const selectedId = selectionTemplateId(selections?.[input.stage]);
    // 选择的变体按编号的最后一段匹配，换了方案的资产仍使用新方案中的同名变体。
    const variant = selectedId?.split(':').slice(4).join(':');
    const chosen =
      options.find((option) => option.templateId === selectedId) ??
      (variant
        ? options.find((option) => option.templateId.split(':').slice(4).join(':') === variant)
        : undefined);
    const option = chosen ?? options.find((item) => item.base) ?? options[0];
    const effective = effectiveTemplate(this.db, option.path);
    return { option, pair: effective.pair, customized: effective.customized, chosen: !!chosen };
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
      character_json: characterInfoJson({
        type: assetType,
        name: context.asset.name,
        brief: summary,
        design: context.asset.design,
      }),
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
    const pair = input.templateOverride ?? resolved.pair;
    validateTemplate(resolved.option.path, pair, this.db);
    const values = this.values(input, false, input.purpose === 'image-generation');
    // 图片模型直接执行图像要求，不接收文字编写阶段的输出格式指令。
    if (input.purpose === 'image-generation') values.output_requirements = '';
    const [system, task] = renderTemplateTexts([pair.systemPrompt, pair.taskPrompt], values, {
      allowedVariables,
    });
    return {
      values,
      /** 本次使用的内置模板编号；写回资产选择时只记录用户明确选择过的变体。 */
      templateId: resolved.option.templateId,
      chosen: resolved.chosen,
      messages: [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: task },
      ],
      template: {
        key: `asset:${resolved.option.assetType}:${input.stage}`,
        label: resolved.option.name,
        revision: 0,
        customized: resolved.customized,
        source:
          resolved.customized || parseCustomTemplatePath(resolved.option.path)
            ? 'custom'
            : 'builtin',
        path: resolved.option.path,
      },
    };
  }

  history(input: { assetId: string }) {
    this.db.require<Asset>('asset', input.assetId);
    return this.db.list<import('../../shared/asset-template').AssetAuthoringRecord>(
      'asset_authoring_record',
      input.assetId,
    );
  }
}
