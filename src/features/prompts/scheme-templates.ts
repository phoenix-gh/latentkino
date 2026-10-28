/**
 * 创作方案与内置模板文件的对应关系（ADR-0003）。
 *
 * 方案只是“用哪一套内置默认提示词”的选择：视频记录方案编号，环节按方案目录找到内置文件，
 * 方案缺少某个环节时使用“通用”方案；翻译等工具环节与方案无关。
 */
import type { StudioDb } from '../../storage/database';
import { assert, type Project, type Video } from '../../shared/domain';
import type { AssetTemplateAssetType, AssetTemplateStage } from '../../shared/asset-template';
import { BUILTIN_FILES, metaText, type BuiltinFile } from './builtin-content';
import { GENERAL_SCHEME_ID, builtinSchemes } from './scheme-catalog';
import { builtinAdapters } from './adapter-catalog';
import { getOperation } from './operations';
import type { PromptPresetVersion, VideoPromptConfig } from './preset-types';

const TOOLS_DIRECTORY = 'tools';
const TOOL_OPERATIONS = ['translate', 'workflowBinding'];

export interface SchemeOption {
  id: string;
  name: string;
  description: string;
}

export function schemeOptions(): SchemeOption[] {
  return builtinSchemes().map(({ id, name, description }) => ({ id, name, description }));
}

export function assertScheme(schemeId: string) {
  assert(
    builtinSchemes().some((scheme) => scheme.id === schemeId),
    'SCHEME_NOT_FOUND',
    '请选择可用的创作方案。',
  );
}

function schemeDirectory(schemeId: string | undefined) {
  const schemes = builtinSchemes();
  return (
    schemes.find((scheme) => scheme.id === schemeId) ??
    schemes.find((scheme) => scheme.id === GENERAL_SCHEME_ID)!
  ).directory;
}

function operationFile(directory: string, operation: string): BuiltinFile | undefined {
  return BUILTIN_FILES.find(
    (file) =>
      file.path.startsWith(directory + '/') &&
      file.template &&
      !file.meta.template &&
      file.meta.operation === operation,
  );
}

/** 方案中某个环节的内置文件路径；方案缺少该环节时使用“通用”方案。 */
export function schemeTemplatePath(schemeId: string | undefined, operation: string): string {
  if (TOOL_OPERATIONS.includes(operation)) {
    const file = operationFile(TOOLS_DIRECTORY, operation);
    assert(file, 'TEMPLATE_NOT_FOUND', `缺少工具环节 ${operation} 的内置提示词。`);
    return file.path;
  }
  const file =
    operationFile(schemeDirectory(schemeId), operation) ??
    operationFile(schemeDirectory(GENERAL_SCHEME_ID), operation);
  assert(file, 'TEMPLATE_NOT_FOUND', `缺少环节 ${operation} 的内置提示词。`);
  return file.path;
}

/**
 * 视频使用的方案：视频记录 → 旧视频副本的来源方案（仅限内置方案）→ 项目默认 → 通用。
 * 旧副本只用来确定方案选择，其中的模板内容不再读取（ADR-0003 迁移规则）。
 */
export function videoSchemeId(db: StudioDb, videoId: string): string {
  const video = db.require<Video>('video', videoId);
  const known = new Set(builtinSchemes().map((scheme) => scheme.id));
  if (video.creativeSchemeId && known.has(video.creativeSchemeId)) return video.creativeSchemeId;
  const legacy = db.get<VideoPromptConfig>('video_prompt_config', `video-prompt:${videoId}`)?.data;
  const legacyScheme = legacy
    ? db.get<PromptPresetVersion>('prompt_preset_version', legacy.sourcePresetVersionId)?.data
        .presetId
    : undefined;
  if (legacyScheme && known.has(legacyScheme)) return legacyScheme;
  const project = db.require<Project>('project', video.projectId);
  if (project.creativeSchemeId && known.has(project.creativeSchemeId))
    return project.creativeSchemeId;
  return GENERAL_SCHEME_ID;
}

/** 视频某个环节的内置文件路径；没有视频时（如工具环节）按“通用”方案。 */
export function videoTemplatePath(db: StudioDb, videoId: string | undefined, operation: string) {
  return schemeTemplatePath(videoId ? videoSchemeId(db, videoId) : undefined, operation);
}

export function schemeName(schemeId: string) {
  return builtinSchemes().find((scheme) => scheme.id === schemeId)?.name ?? '通用';
}

export interface AssetTemplateOption {
  path: string;
  /** 内置模板编号，资产选择展示方式变体时记录它。 */
  templateId: string;
  name: string;
  description: string;
  assetType: AssetTemplateAssetType;
  stage: AssetTemplateStage;
  /** 基础模板（非展示方式变体）。 */
  base: boolean;
}

/** 方案中的资产模板；方案没有资产模板时使用“通用”方案。 */
export function schemeAssetTemplates(schemeId: string | undefined): AssetTemplateOption[] {
  const read = (directory: string) =>
    BUILTIN_FILES.filter(
      (file) => file.path.startsWith(directory + '/') && file.template && file.meta.template,
    ).map((file) => {
      const [, assetType, stage] = metaText(file, 'operation').split(':');
      const templateId = metaText(file, 'template');
      return {
        path: file.path,
        templateId,
        name: metaText(file, 'name'),
        description: typeof file.meta.description === 'string' ? file.meta.description : '',
        assetType: assetType as AssetTemplateAssetType,
        stage: stage as AssetTemplateStage,
        base: templateId.split(':').length <= 4,
      };
    });
  const own = read(schemeDirectory(schemeId));
  return own.length ? own : read(schemeDirectory(GENERAL_SCHEME_ID));
}

export interface TemplateCatalogEntry {
  path: string;
  label: string;
  group: string;
}

/** 设置页面列出的全部模板：各方案的创作环节与资产模板、模型写法、工具。 */
export function templateCatalog() {
  return {
    schemes: builtinSchemes().map((scheme) => ({
      id: scheme.id,
      name: scheme.name,
      description: scheme.description,
      operations: BUILTIN_FILES.filter(
        (file) =>
          file.path.startsWith(scheme.directory + '/') && file.template && !file.meta.template,
      ).map((file) => ({
        path: file.path,
        label: getOperation(metaText(file, 'operation'))?.label ?? metaText(file, 'operation'),
        family: getOperation(metaText(file, 'operation'))?.family ?? 'storyboard',
      })),
      assets: schemeAssetTemplates(scheme.id).map((template) => ({
        path: template.path,
        label: template.name,
      })),
    })),
    adapters: builtinAdapters().map((adapter) => {
      const directory = BUILTIN_FILES.find(
        (file) => file.path.endsWith('/_adapter.md') && file.meta.id === adapter.id,
      )!.path.slice(0, -'_adapter.md'.length);
      return {
        id: adapter.id,
        name: adapter.name,
        description: adapter.description,
        templates: BUILTIN_FILES.filter(
          (file) => file.path.startsWith(directory) && file.template,
        ).map((file) => {
          const mode = file.path.slice(directory.length, -'.md'.length);
          return { path: file.path, label: mode === 'rewrite' ? '全部生成方式' : mode };
        }),
      };
    }),
    tools: BUILTIN_FILES.filter(
      (file) => file.path.startsWith(TOOLS_DIRECTORY + '/') && file.template,
    ).map((file) => ({
      path: file.path,
      label: typeof file.meta.name === 'string' ? file.meta.name : file.path,
    })),
  };
}
