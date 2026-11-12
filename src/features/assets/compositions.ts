/**
 * 素材构图（ADR-0005）：一段纯文字，按素材类型区分，由图片提示词模板的 {{composition}} 引用。
 *
 * - 内置构图来自 src/prompts/builtin/compositions/<类型>/，所有方案都能用。
 * - 用户构图全局保存，不属于任何项目，可以新增、编辑、删除。
 * - 素材在 templateSelections.composition 记录选择：不填用方案默认，'none' 为无；
 *   引用的构图找不到时按“无”处理。
 */
import { isDesignAssetType } from '../../shared/asset-content';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import { assert, type Asset, type AssetDraft, type Entity } from '../../shared/domain';
import {
  ASSET_TEMPLATE_TYPES,
  NO_COMPOSITION,
  type AssetTemplateAssetType,
} from '../../shared/asset-template';
import { BUILTIN_FILES, metaText } from '../prompts/builtin-content';
import { GENERAL_SCHEME_ID, builtinSchemes } from '../prompts/scheme-catalog';
import { CREATIVE_SCHEME_KIND, type CreativeScheme } from '../prompts/creative-scheme-store';

export const COMPOSITION_KIND = 'asset_composition';
export const COMPOSITION_TEXT_LIMIT = 2000;
const COMPOSITION_NAME_LIMIT = 40;
const CUSTOM_PREFIX = 'custom:composition:';

export interface AssetComposition extends Entity {
  assetType: AssetTemplateAssetType;
  name: string;
  text: string;
}

export interface CompositionOption {
  id: string;
  assetType: AssetTemplateAssetType;
  name: string;
  text: string;
  builtin: boolean;
  /** 用户构图的修订号，编辑和删除时用于冲突检查。 */
  revision?: number;
}

export function builtinCompositions(): CompositionOption[] {
  return BUILTIN_FILES.filter((file) => file.path.startsWith('compositions/')).map((file) => {
    const assetType = metaText(file, 'assetType') as AssetTemplateAssetType;
    assert(ASSET_TEMPLATE_TYPES.includes(assetType), 'INVALID_BUILTIN', `${file.path}：类型无效。`);
    return {
      id: metaText(file, 'id'),
      assetType,
      name: metaText(file, 'name'),
      text: file.text ?? '',
      builtin: true,
    };
  });
}

function customCompositions(db: StudioDb): CompositionOption[] {
  return db.list<AssetComposition>(COMPOSITION_KIND).map((item) => ({
    id: item.id,
    assetType: item.assetType,
    name: item.name,
    text: item.text,
    builtin: false,
    revision: item.revision,
  }));
}

/** 某类型可选的构图：内置在前，用户构图按创建时间排在后面。 */
export function listCompositions(
  db: StudioDb,
  assetType: AssetTemplateAssetType,
): CompositionOption[] {
  return [...builtinCompositions(), ...customCompositions(db)].filter(
    (item) => item.assetType === assetType,
  );
}

/**
 * 方案给该类型指定的默认构图；自定义方案使用另存时记下的默认，旧方案没有记录时按“通用”。
 * 方案没有指定时为“无”。
 */
export function schemeDefaultComposition(
  db: StudioDb,
  schemeId: string | undefined,
  assetType: AssetTemplateAssetType,
): string | undefined {
  const custom = schemeId
    ? db.get<CreativeScheme>(CREATIVE_SCHEME_KIND, schemeId)?.data
    : undefined;
  if (custom?.compositions) return custom.compositions[assetType];
  const schemes = builtinSchemes();
  const scheme =
    schemes.find((item) => !custom && item.id === schemeId) ??
    schemes.find((item) => item.id === GENERAL_SCHEME_ID);
  const value = scheme?.defaultCompositions[assetType];
  return value || undefined;
}

/**
 * 本次使用的构图：选择 → 方案默认；“无”或找不到时文字为空。
 * 返回的 id 是实际使用的构图编号，界面据此显示当前选项。
 */
export function resolveComposition(
  db: StudioDb,
  input: {
    assetType: AssetTemplateAssetType;
    selection?: string;
    schemeId?: string;
  },
): { id?: string; text: string } {
  const selected = input.selection ?? schemeDefaultComposition(db, input.schemeId, input.assetType);
  if (!selected || selected === NO_COMPOSITION) return { text: '' };
  const option = listCompositions(db, input.assetType).find((item) => item.id === selected);
  return option ? { id: option.id, text: option.text } : { text: '' };
}

/** 保存素材时校验构图选择：只能是“无”或同类型构图；与原值相同的选择原样保留。 */
export function assertCompositionSelection(
  db: StudioDb,
  assetType: Asset['type'],
  selection: string | undefined,
  previous?: string,
) {
  if (selection === undefined || selection === NO_COMPOSITION || selection === previous) return;
  assert(isDesignAssetType(assetType), 'ASSET_TEMPLATE_MISMATCH', '镜头画面不使用构图。');
  assert(
    listCompositions(db, assetType).some((item) => item.id === selection),
    'COMPOSITION_MISMATCH',
    '构图不存在或与当前素材类型不匹配。',
  );
}

const saveSchema = z
  .object({
    id: z.string().min(1).optional(),
    assetType: z.enum(ASSET_TEMPLATE_TYPES),
    name: z.string(),
    text: z.string(),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();

export class AssetCompositionService {
  constructor(private db: StudioDb) {}

  list(input: { assetType: AssetTemplateAssetType }): CompositionOption[] {
    assert(ASSET_TEMPLATE_TYPES.includes(input.assetType), 'INVALID_ASSET_TYPE');
    return listCompositions(this.db, input.assetType);
  }

  /** 新增或编辑用户构图；内置构图只读，需复制后再改。 */
  save(input: z.input<typeof saveSchema>): CompositionOption {
    const parsed = saveSchema.safeParse(input);
    assert(parsed.success, 'INVALID_COMPOSITION', '构图内容格式无效。');
    const request = parsed.data;
    const name = request.name.trim();
    const text = request.text.trim();
    assert(name, 'INVALID_COMPOSITION', '请输入构图名称。');
    assert(
      name.length <= COMPOSITION_NAME_LIMIT,
      'INVALID_COMPOSITION',
      `构图名称最多 ${COMPOSITION_NAME_LIMIT} 字。`,
    );
    assert(text, 'INVALID_COMPOSITION', '请填写构图要求。');
    assert(
      text.length <= COMPOSITION_TEXT_LIMIT,
      'INVALID_COMPOSITION',
      `构图要求最多 ${COMPOSITION_TEXT_LIMIT} 字。`,
    );
    const existing = request.id
      ? this.db.get<AssetComposition>(COMPOSITION_KIND, request.id)?.data
      : undefined;
    assert(
      !request.id || existing,
      'COMPOSITION_NOT_FOUND',
      request.id?.startsWith(CUSTOM_PREFIX) ? '构图已被删除。' : '内置构图不能修改，请复制后再改。',
    );
    assert(
      !existing || existing.assetType === request.assetType,
      'COMPOSITION_MISMATCH',
      '不能修改构图的素材类型。',
    );
    assert(
      !listCompositions(this.db, request.assetType).some(
        (item) => item.name === name && item.id !== request.id,
      ),
      'DUPLICATE_COMPOSITION',
      '同类型中已有同名构图。',
    );
    const id = existing?.id ?? `${CUSTOM_PREFIX}${randomUUID()}`;
    const saved = this.db.put<Omit<AssetComposition, keyof Entity>>(
      COMPOSITION_KIND,
      id,
      { assetType: request.assetType, name, text },
      existing ? request.expectedRevision : 0,
    ).data;
    return {
      id: saved.id,
      assetType: saved.assetType,
      name: saved.name,
      text: saved.text,
      builtin: false,
      revision: saved.revision,
    };
  }

  /** 使用这个构图的素材数（正式素材与最近编辑去重后按素材计）。 */
  usage(input: { id: string }): { assets: number } {
    return { assets: this.referencingAssetIds(input.id).size };
  }

  /** 删除用户构图；同一事务内把引用它的素材和最近编辑改为“无”。 */
  remove(input: { id: string; expectedRevision: number }): { assets: number } {
    assert(input.id.startsWith(CUSTOM_PREFIX), 'COMPOSITION_READONLY', '内置构图不能删除。');
    return this.db.transaction(() => {
      const affected = this.referencingAssetIds(input.id);
      const removed = this.db.remove(COMPOSITION_KIND, input.id, input.expectedRevision);
      assert(removed, 'COMPOSITION_NOT_FOUND', '构图已被删除。');
      for (const asset of this.db.list<Asset>('asset')) {
        if (asset.templateSelections?.composition !== input.id) continue;
        this.db.put<Asset>('asset', asset.id, {
          ...asset,
          templateSelections: { ...asset.templateSelections, composition: NO_COMPOSITION },
        });
      }
      for (const draft of this.db.list<AssetDraft>('asset_draft')) {
        if (draft.content.templateSelections?.composition !== input.id) continue;
        this.db.put<AssetDraft>('asset_draft', draft.id, {
          ...draft,
          content: {
            ...draft.content,
            templateSelections: {
              ...draft.content.templateSelections,
              composition: NO_COMPOSITION,
            },
          },
        });
      }
      return { assets: affected.size };
    });
  }

  private referencingAssetIds(id: string) {
    const ids = new Set<string>();
    for (const asset of this.db.list<Asset>('asset')) {
      if (!asset.deletedAt && asset.templateSelections?.composition === id) ids.add(asset.id);
    }
    for (const draft of this.db.list<AssetDraft>('asset_draft')) {
      if (draft.content.templateSelections?.composition === id) ids.add(draft.assetId);
    }
    return ids;
  }
}
