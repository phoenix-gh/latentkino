import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import { assert, type Project, type Video } from '../../shared/domain';
import { effectiveTemplate, templateOperation } from './overrides';
import { GENERAL_SCHEME_ID } from './scheme-catalog';
import {
  schemeAssetTemplates,
  schemeOptions,
  schemeTemplatePath,
  templateCatalog,
} from './scheme-templates';
import {
  CREATIVE_SCHEME_KIND,
  sourceTemplatePath,
  type CreativeScheme,
} from './creative-scheme-store';
import type { PromptPairTemplate } from './operations';
import { ASSET_TEMPLATE_TYPES, type AssetTemplateAssetType } from '../../shared/asset-template';
import { schemeDefaultComposition } from '../assets/compositions';

/** 新方案固定复制来源当前的全部模板，后续各方案独立修改。 */
export class CreativeSchemeService {
  constructor(private db: StudioDb) {}

  private validName(name: string, exceptId?: string) {
    assert(typeof name === 'string', 'INVALID_SCHEME_NAME', '请输入方案名称。');
    const trimmed = name.trim();
    assert(
      trimmed && trimmed.length <= 80,
      'INVALID_SCHEME_NAME',
      '请输入不超过 80 字的方案名称。',
    );
    assert(
      !schemeOptions(this.db).some(
        (scheme) =>
          scheme.id !== exceptId && scheme.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
      ),
      'DUPLICATE_SCHEME',
      '已有同名创作方案。',
    );
    return trimmed;
  }

  create(input: { name: string; sourceSchemeId: string }): CreativeScheme {
    const name = this.validName(input.name);
    const catalog = templateCatalog(this.db);
    const source = catalog.schemes.find((scheme) => scheme.id === input.sourceSchemeId);
    assert(source, 'SCHEME_NOT_FOUND', '请选择可用的来源方案。');
    const general = catalog.schemes.find((scheme) => scheme.id === GENERAL_SCHEME_ID);
    assert(general, 'SCHEME_NOT_FOUND');
    const operations: Record<string, string> = {};
    const defaults: Record<string, PromptPairTemplate> = {};
    const sourceOperations = source.id.startsWith('custom:scheme:')
      ? source.operations
      : [...source.operations, ...general.operations];
    for (const entry of sourceOperations) {
      const operation = templateOperation(entry.path, this.db);
      if (operations[operation]) continue;
      const selected = schemeTemplatePath(source.id, operation, this.db);
      const original = sourceTemplatePath(selected);
      operations[operation] = original;
      defaults[original] = structuredClone(effectiveTemplate(this.db, selected).pair);
    }
    const assets = schemeAssetTemplates(source.id, this.db).map((option) => {
      const original = sourceTemplatePath(option.path);
      defaults[original] = structuredClone(effectiveTemplate(this.db, option.path).pair);
      return { ...option, path: original };
    });
    const compositions: Partial<Record<AssetTemplateAssetType, string>> = {};
    for (const assetType of ASSET_TEMPLATE_TYPES) {
      const composition = schemeDefaultComposition(this.db, source.id, assetType);
      if (composition) compositions[assetType] = composition;
    }
    const id = `custom:scheme:${randomUUID()}`;
    return this.db.put(CREATIVE_SCHEME_KIND, id, {
      name,
      description: source.description,
      operations,
      assets,
      defaults,
      compositions,
    }).data as CreativeScheme;
  }

  rename(input: { schemeId: string; name: string; expectedRevision: number }): CreativeScheme {
    const scheme = this.db.require<CreativeScheme>(CREATIVE_SCHEME_KIND, input.schemeId);
    return this.db.put<CreativeScheme>(
      CREATIVE_SCHEME_KIND,
      scheme.id,
      { ...scheme, name: this.validName(input.name, scheme.id) },
      input.expectedRevision,
    ).data;
  }

  /** 修改方案名称和说明；新方案的说明默认沿用来源方案，需要单独改成自己的定位。 */
  updateInfo(input: {
    schemeId: string;
    name?: string;
    description?: string;
    expectedRevision: number;
  }): CreativeScheme {
    const scheme = this.db.require<CreativeScheme>(CREATIVE_SCHEME_KIND, input.schemeId);
    const description = input.description === undefined ? scheme.description : input.description;
    assert(
      typeof description === 'string' && description.trim().length <= 500,
      'INVALID_SCHEME_DESCRIPTION',
      '方案说明不能超过 500 字。',
    );
    return this.db.put<CreativeScheme>(
      CREATIVE_SCHEME_KIND,
      scheme.id,
      {
        ...scheme,
        name: input.name === undefined ? scheme.name : this.validName(input.name, scheme.id),
        description: description.trim(),
      },
      input.expectedRevision,
    ).data;
  }

  remove(input: { schemeId: string; expectedRevision: number }) {
    const scheme = this.db.require<CreativeScheme>(CREATIVE_SCHEME_KIND, input.schemeId);
    const usedByProject = this.db
      .list<Project>('project')
      .some((project) => project.creativeSchemeId === scheme.id);
    const usedByVideo = this.db
      .list<Video>('video')
      .some((video) => !video.deletedAt && video.creativeSchemeId === scheme.id);
    assert(
      !usedByProject && !usedByVideo,
      'SCHEME_IN_USE',
      '此方案正在被项目或视频使用，请先更换使用的方案。',
    );
    return this.db.transaction(() => {
      this.db.remove(CREATIVE_SCHEME_KIND, scheme.id, input.expectedRevision);
      for (const override of this.db.list<{ id: string; path: string }>('prompt_override'))
        if (override.path.startsWith(`custom-schemes/${scheme.id}/`))
          this.db.remove('prompt_override', override.id);
      return { removed: true };
    });
  }
}
