import { isDesignAsset } from '../../shared/asset-content';
import { z } from 'zod';
import type { StudioDb } from '../../storage/database';
import {
  assert,
  type Asset,
  type AssetDraft,
  type AssetEditableContent,
  type AssetVersion,
  type Job,
  type MediaFile,
} from '../../shared/domain';
import {
  assetEditableContent,
  assetWithDraft,
  latestAssetCandidate,
} from '../../shared/asset-editing';
import { AssetTemplateService } from '../prompts/asset-template-service';

const editableContentSchema = z
  .object({
    name: z.string(),
    type: z.enum(['character', 'scene', 'prop']),
    brief: z.string().optional(),
    description: z.string().optional(),
    design: z.string().optional(),
    referenceImages: z
      .array(
        z
          .object({
            id: z.string(),
            projectId: z.string(),
            fileId: z.string(),
            name: z.string(),
            revision: z.number(),
            createdAt: z.string(),
            updatedAt: z.string(),
          })
          .strict(),
      )
      .optional(),
    prompt: z.string(),
    promptFormat: z.enum(['legacy-body', 'complete']).optional(),
    promptDesignRevision: z.string().optional(),
    templateSelections: z
      .object({
        design: z.string().min(1).optional(),
        imagePrompt: z.string().min(1).optional(),
        composition: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** 最近编辑独立保存；正式内容只在显式采纳成功图片时与图片快照一起提交。 */
export class AssetDraftService {
  constructor(private db: StudioDb) {}

  private requireEditableAsset(assetId: string): Asset {
    const asset = this.db.require<Asset>('asset', assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(isDesignAsset(asset), 'INVALID_ASSET', '最近编辑仅适用于角色、场景和道具。');
    return asset;
  }

  get(input: { assetId: string }): AssetDraft {
    const asset = this.requireEditableAsset(input.assetId);
    const draftId = `asset-draft:${asset.id}`;
    const draft = this.db.get<AssetDraft>('asset_draft', draftId)?.data;
    if (draft) {
      assert(draft.content.type === asset.type, 'ASSET_TYPE_IMMUTABLE', '已有资产的类型不可变更。');
      return { ...draft, content: assetEditableContent(draft.content) };
    }
    return {
      id: draftId,
      revision: 0,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
      assetId: asset.id,
      projectId: asset.projectId,
      content: assetEditableContent(asset),
    };
  }

  save(input: {
    assetId: string;
    expectedRevision: number;
    content: AssetEditableContent;
  }): AssetDraft {
    return this.db.transaction(() => {
      const asset = this.requireEditableAsset(input.assetId);
      const current = this.get(input);
      assert(
        Number.isSafeInteger(input.expectedRevision) &&
          input.expectedRevision >= 0 &&
          current.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '最近编辑已在其他位置更新，请重新载入后修改。',
      );
      const parsed = editableContentSchema.safeParse(input.content);
      assert(parsed.success, 'INVALID_ASSET_DRAFT', '素材编辑内容格式无效。');
      const content = assetEditableContent(parsed.data);
      for (const image of content.referenceImages ?? []) {
        const stored = this.db.require<import('../../shared/domain').ReferenceImage>(
          'reference_image',
          image.id,
        );
        assert(
          stored.projectId === asset.projectId &&
            stored.fileId === image.fileId &&
            stored.name === image.name,
          'PROJECT_MISMATCH',
        );
      }
      assert(content.type === asset.type, 'ASSET_TYPE_IMMUTABLE', '已有资产的类型不可变更。');
      new AssetTemplateService(this.db).validateSelections(
        content.type,
        content.templateSelections,
        current.content.type === content.type ? current.content.templateSelections : undefined,
      );
      return this.db.put(
        'asset_draft',
        current.id,
        { assetId: asset.id, projectId: asset.projectId, content },
        input.expectedRevision,
        asset.id,
      ).data;
    });
  }

  readAsset(input: { assetId: string; expectedRevision?: number }): {
    asset: Asset;
    draft: AssetDraft;
  } {
    const asset = this.requireEditableAsset(input.assetId);
    const draft = this.get(input);
    if (input.expectedRevision !== undefined)
      assert(
        draft.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '最近编辑已改变，请保存当前内容后重试。',
      );
    return { asset: assetWithDraft(asset, draft), draft };
  }

  adopt(input: { assetId: string; versionId: string; expectedRevision: number }): Asset {
    return this.db.transaction(() => {
      const asset = this.requireEditableAsset(input.assetId);
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '正式素材已更新，请刷新后再采纳。',
      );
      const version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(
        version.projectId === asset.projectId &&
          (version.assetId === asset.id || version.id === asset.sourceAssetVersionId),
        'INVALID_SOURCE',
        '图片不属于当前素材。',
      );
      assert(
        this.db.get<MediaFile>('file', version.fileId)?.data.mime.startsWith('image/'),
        'INVALID_ASSET_CANDIDATE',
        '只能采纳已经保存的图片文件。',
      );
      const latest = latestAssetCandidate(
        asset,
        this.db.list<AssetVersion>('asset_version'),
        this.db.list<Job>('job'),
      );
      assert(
        latest?.id === version.id,
        'ASSET_CANDIDATE_CHANGED',
        '已有更新的成功图片，请刷新后采纳最新结果。',
      );
      let content = assetEditableContent(asset);
      if (version.contentSnapshot) {
        const parsed = editableContentSchema.safeParse(version.contentSnapshot);
        assert(parsed.success, 'INVALID_ASSET_DRAFT', '图片的素材快照格式无效。');
        content = assetEditableContent(parsed.data);
        assert(
          content.type === asset.type,
          'ASSET_TYPE_IMMUTABLE',
          '图片快照的类型与资产不一致，无法采纳。',
        );
        assert(content.name.trim(), 'INVALID_NAME', '图片对应的素材名称不能为空。');
        new AssetTemplateService(this.db).validateSelections(
          content.type,
          content.templateSelections,
          content.templateSelections,
        );
      }
      // 不更新 asset_draft，确保采纳较早生成的图片时仍能恢复之后继续输入的内容。
      return this.db.put(
        'asset',
        asset.id,
        { ...asset, ...content, adoptedVersionId: version.id },
        asset.revision,
      ).data;
    });
  }
}
