/**
 * 外部 agent（通过 MCP）查询和编辑项目共享素材、视频（本集）素材的业务规则。
 *
 * 复用现有 AssetService、AssetDraftService、VoiceAssetService、ReferenceImageService 和构图规则，
 * 不绕过任何校验或乐观锁；支持采用已保存的素材版本，不提供删除素材或直接提交生图。
 */
import { z } from 'zod';
import {
  assert,
  type Asset,
  type AssetVersion,
  type Project,
  type Segment,
  type StageRevision,
  type Video,
} from '../../shared/domain';
import {
  assetSummary,
  assetSummaryFields,
  isAudioAsset,
  isDesignAsset,
  isLibraryAsset,
  isLibraryImageType,
  LIBRARY_ASSET_TYPES,
  DESIGN_ASSET_TYPES,
} from '../../shared/asset-content';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { assetEditableContent } from '../../shared/asset-editing';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { AssetService } from '../assets/service';
import type { AssetDraftService } from '../assets/draft-service';
import type { VoiceAssetService } from '../assets/voice-service';
import { ReferenceImageService } from '../assets/reference-image-service';
import {
  listCompositions,
  resolveComposition,
  schemeDefaultComposition,
} from '../assets/compositions';
import { videoSchemeId } from '../prompts/scheme-templates';

const projectIdSchema = z.object({ projectId: z.string().uuid() });
const videoIdSchema = z.object({ videoId: z.string().uuid() });
const assetIdSchema = z.object({ assetId: z.string().uuid() });

const listAssetsSchema = z.object({
  projectId: z.string().uuid(),
  videoId: z.string().uuid().optional(),
  type: z.enum(LIBRARY_ASSET_TYPES).optional(),
});

const listCompositionsSchema = z.object({
  assetType: z.enum(DESIGN_ASSET_TYPES),
  projectId: z.string().uuid().optional(),
  videoId: z.string().uuid().optional(),
});

const createAssetSchema = z.object({
  projectId: z.string().uuid(),
  videoId: z.string().uuid().optional(),
  type: z.enum(LIBRARY_ASSET_TYPES),
  name: z.string().trim().min(1, '请输入素材名称。').max(100),
  summary: z.string().max(10_000).optional(),
  design: z.string().max(50_000).optional(),
  prompt: z.string().max(50_000).optional(),
  traits: z.string().max(10_000).optional(),
  composition: z.string().min(1).max(200).optional(),
});

const saveDraftSchema = z.object({
  assetId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  name: z.string().trim().min(1, '请输入素材名称。').max(100).optional(),
  summary: z.string().max(10_000).optional(),
  design: z.string().max(50_000).optional(),
  prompt: z.string().max(50_000).optional(),
  /** 传空字符串清除自定义选择，恢复为方案默认构图；传 'none' 表示无构图。 */
  composition: z.string().max(200).optional(),
  referenceImageIds: z.array(z.string().uuid()).max(20).optional(),
});

const updateCharacterProfileSchema = z.object({
  assetId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
  traits: z.string().max(10_000).optional(),
  /** 传空字符串清除默认音色。 */
  defaultVoiceAssetId: z.union([z.string().uuid(), z.literal('')]).optional(),
});

const shareAssetSchema = z.object({
  assetId: z.string().uuid(),
  expectedRevision: z.number().int().min(0),
});

const adoptAssetVersionSchema = z.object({
  assetId: z.string().uuid(),
  versionId: z.string().uuid(),
  /** 省略时使用素材最新修订号；传入时严格校验乐观锁。 */
  expectedRevision: z.number().int().min(0).optional(),
});

const importAssetImageSchema = z.discriminatedUnion('target', [
  z.object({
    target: z.literal('version'),
    assetId: z.string().uuid(),
    path: z.string().min(1),
  }),
  z.object({
    target: z.literal('reference'),
    projectId: z.string().uuid(),
    paths: z.array(z.string().min(1)).min(1).max(9),
  }),
]);

const importAssetAudioSchema = z.object({
  assetId: z.string().uuid(),
  path: z.string().trim().min(1, '请提供本机音频或视频文件路径。'),
  startSeconds: z.number().min(0).optional(),
  endSeconds: z.number().positive().optional(),
  adopt: z.boolean().optional(),
});

export class AgentAssetService {
  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private assets: AssetService,
    private assetDrafts: AssetDraftService,
    private notify: (event: unknown) => void,
    private voiceAssets?: VoiceAssetService,
  ) {}

  listProjects() {
    return this.projects.list().map((project) => ({
      id: project.id,
      name: project.name,
      description: project.description,
      style: project.style,
      creativeSchemeId: project.creativeSchemeId,
      productionMode: project.productionMode ?? 'storyboard',
      ratioLocked: project.ratioLocked,
      aspectRatio: project.defaultSpec.aspectRatio,
      resolution: project.defaultSpec.resolution,
      revision: project.revision,
      updatedAt: project.updatedAt,
    }));
  }

  listVideos(rawInput: { projectId: string }) {
    const { projectId } = projectIdSchema.parse(rawInput);
    this.db.require<Project>('project', projectId);
    return this.projects.listVideos(projectId).map((video) => ({
      id: video.id,
      revision: video.revision,
      projectId: video.projectId,
      title: video.title,
      brief: video.brief,
      creativeSchemeId: video.creativeSchemeId,
      productionMode: video.productionMode ?? 'storyboard',
      aspectRatio: video.spec.aspectRatio,
      resolution: video.spec.resolution,
      stageStates: video.stageStates,
      updatedAt: video.updatedAt,
    }));
  }

  /** 读取视频的创意、剧本、分镜和素材方案等上下文，便于 agent 提取或补齐本集素材。 */
  getVideoContext(rawInput: { videoId: string }) {
    const { videoId } = videoIdSchema.parse(rawInput);
    const video = this.db.require<Video>('video', videoId);
    assert(!video.deletedAt, 'NOT_FOUND', '视频已删除。');
    const project = this.db.require<Project>('project', video.projectId);
    const stages = this.db
      .list<StageRevision>('stage', videoId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const latestStages: Record<string, { status: string; content: unknown; updatedAt: string }> =
      {};
    for (const stage of stages) {
      if (latestStages[stage.stage]) continue;
      latestStages[stage.stage] = {
        status: stage.status,
        content: stage.content,
        updatedAt: stage.updatedAt,
      };
    }
    const segments = this.db
      .list<Segment>('segment', videoId)
      .filter((segment) => segment.active)
      .sort((left, right) => left.order - right.order)
      .map((segment) => ({
        id: segment.id,
        order: segment.order,
        title: segment.title,
        description: segment.description,
        seconds: segment.plannedSeconds,
      }));
    return {
      project: {
        id: project.id,
        revision: project.revision,
        name: project.name,
        style: project.style,
        description: project.description,
      },
      video: {
        id: video.id,
        revision: video.revision,
        title: video.title,
        brief: video.brief,
        creativeSchemeId: videoSchemeId(this.db, video.id),
        productionMode: video.productionMode ?? 'storyboard',
        aspectRatio: video.spec.aspectRatio,
        resolution: video.spec.resolution,
      },
      stages: latestStages,
      segments,
    };
  }

  /**
   * 列出素材：不传 videoId 返回项目共享素材；传 videoId 返回本集素材与同项目可用的共享素材。
   * 仅返回素材库管理的图片与音色，不含分镜自动提取的镜头画面。
   */
  listAssets(rawInput: { projectId: string; videoId?: string; type?: string }) {
    const input = listAssetsSchema.parse(rawInput);
    this.db.require<Project>('project', input.projectId);
    if (input.videoId) {
      const video = this.db.require<Video>('video', input.videoId);
      assert(!video.deletedAt && video.projectId === input.projectId, 'PROJECT_MISMATCH');
    }
    const allAssets = this.db
      .list<Asset>('asset', input.projectId)
      .filter((asset) => !asset.deletedAt && isLibraryAsset(asset))
      .filter((asset) => !input.type || asset.type === input.type);
    const allVersions = this.db
      .list<AssetVersion>('asset_version')
      .filter((version) => version.projectId === input.projectId);

    const summarize = (asset: Asset) => this.summarizeAsset(asset, allVersions);

    if (!input.videoId) {
      const shared = allAssets.filter((asset) => !asset.videoId).map(summarize);
      return { scope: 'project' as const, projectId: input.projectId, assets: shared };
    }
    const videoId = input.videoId;
    const episodeAssets = allAssets
      .filter((asset) => isEpisodeAsset(asset, videoId))
      .map(summarize);
    const sharedAssets = allAssets
      .filter((asset) => !asset.videoId && asset.originVideoId !== videoId)
      .map(summarize);
    return {
      scope: 'video' as const,
      projectId: input.projectId,
      videoId,
      episodeAssets,
      sharedAssets,
    };
  }

  /** 读取单个素材的正式内容、最近编辑草稿、版本和可预览的图片文件编号。 */
  getAsset(rawInput: { assetId: string }) {
    const { assetId } = assetIdSchema.parse(rawInput);
    const asset = this.db.require<Asset>('asset', assetId);
    assert(
      !asset.deletedAt && isLibraryAsset(asset),
      'INVALID_ASSET',
      '找不到该素材或素材已删除。',
    );
    const versions = this.assetVersions(asset);
    const adoptedVersion = versions.find((version) => version.id === asset.adoptedVersionId);
    const latestVersion = versions[0];
    const schemeId = this.resolveSchemeId(asset.projectId, asset.videoId);

    const draftRecord = isLibraryImageType(asset.type)
      ? this.assetDrafts.get({ assetId: asset.id })
      : null;
    const effectiveComposition = isDesignAsset(asset)
      ? resolveComposition(this.db, {
          assetType: asset.type,
          selection: draftRecord?.content.templateSelections?.composition,
          schemeId,
        })
      : undefined;

    const previewFiles: { label: string; fileId: string }[] = [];
    if (isLibraryImageType(asset.type)) {
      if (adoptedVersion) {
        previewFiles.push({
          label: `已采纳版本 (${adoptedVersion.id})`,
          fileId: adoptedVersion.fileId,
        });
      }
      if (latestVersion && latestVersion.id !== adoptedVersion?.id) {
        previewFiles.push({
          label: `最新候选版本 (${latestVersion.id})`,
          fileId: latestVersion.fileId,
        });
      }
    }

    return {
      asset: {
        id: asset.id,
        projectId: asset.projectId,
        videoId: asset.videoId,
        originVideoId: asset.originVideoId,
        scope: asset.videoId ? ('episode' as const) : ('shared' as const),
        type: asset.type,
        name: asset.name,
        summary: assetSummary(asset),
        design: asset.design ?? '',
        prompt: asset.prompt,
        traits: asset.type === 'character' ? (asset.traits ?? '') : undefined,
        defaultVoiceAssetId: asset.type === 'character' ? asset.defaultVoiceAssetId : undefined,
        templateSelections: asset.templateSelections,
        adoptedVersionId: asset.adoptedVersionId,
        revision: asset.revision,
        updatedAt: asset.updatedAt,
      },
      draft: draftRecord
        ? {
            revision: draftRecord.revision,
            name: draftRecord.content.name,
            summary: assetSummary(draftRecord.content),
            design: draftRecord.content.design ?? '',
            prompt: draftRecord.content.prompt,
            templateSelections: draftRecord.content.templateSelections,
            referenceImages: (draftRecord.content.referenceImages ?? []).map((image) => ({
              id: image.id,
              name: image.name,
              fileId: image.fileId,
            })),
            effectiveComposition,
          }
        : undefined,
      versions: versions.map((version) => ({
        versionId: version.id,
        fileId: version.fileId,
        isAdopted: version.id === asset.adoptedVersionId,
        sourceJobId: version.sourceJobId,
        durationSeconds: version.durationSeconds,
        sourceRange: version.sourceRange,
        createdAt: version.createdAt,
      })),
      previewFiles,
    };
  }

  listCompositions(rawInput: { assetType: string; projectId?: string; videoId?: string }) {
    const input = listCompositionsSchema.parse(rawInput);
    const schemeId = this.resolveSchemeId(input.projectId, input.videoId);
    const defaultCompositionId = schemeDefaultComposition(this.db, schemeId, input.assetType);
    const options = listCompositions(this.db, input.assetType).map((option) => ({
      id: option.id,
      name: option.name,
      text: option.text,
      builtin: option.builtin,
      isDefault: option.id === defaultCompositionId,
    }));
    return { assetType: input.assetType, schemeId, defaultCompositionId, options };
  }

  /** 新建共享素材（无 videoId）或本集素材（带 videoId），并通知界面刷新。 */
  createAsset(rawInput: unknown) {
    const input = createAssetSchema.parse(rawInput);
    const isImage = isLibraryImageType(input.type);
    assert(
      isImage || (!input.design && !input.prompt && !input.composition),
      'INVALID_ASSET_TYPE',
      '音频素材不支持美术设定、生图提示词或构图。',
    );
    const summaryFields = assetSummaryFields(input.type, input.summary ?? '');
    let created = this.assets.create({
      projectId: input.projectId,
      videoId: input.videoId,
      type: input.type,
      name: input.name,
      ...summaryFields,
      design: isImage ? input.design : undefined,
      prompt: isImage ? (input.prompt ?? '') : '',
      templateSelections:
        isImage && input.composition ? { composition: input.composition } : undefined,
    });
    if (input.type === 'character' && input.traits?.trim()) {
      created = this.assets.updateTraits({
        assetId: created.id,
        expectedRevision: created.revision,
        traits: input.traits,
      });
    }
    this.notify({ type: 'asset.updated', entityId: created.id });
    return {
      assetId: created.id,
      projectId: created.projectId,
      videoId: created.videoId,
      scope: created.videoId ? ('episode' as const) : ('shared' as const),
      type: created.type,
      name: created.name,
      revision: created.revision,
      ...(isImage ? { draftRevision: 0 } : {}),
    };
  }

  /**
   * 更新设计素材的最近编辑草稿（只覆盖传入字段），不改动已采纳的正式内容；
   * 发出 asset.draft.updated，已打开且未编辑的素材编辑器会自动载入最新草稿。
   */
  saveAssetDraft(rawInput: unknown) {
    const input = saveDraftSchema.parse(rawInput);
    const asset = this.db.require<Asset>('asset', input.assetId);
    assert(
      !asset.deletedAt && isLibraryImageType(asset.type),
      'INVALID_ASSET',
      '请选择素材库中的图片。',
    );
    const current = this.assetDrafts.get({ assetId: asset.id });
    const nextContent = structuredClone(current.content);
    if (input.name !== undefined) nextContent.name = input.name;
    if (input.summary !== undefined) {
      Object.assign(nextContent, assetSummaryFields(asset.type, input.summary));
    }
    if (input.design !== undefined) nextContent.design = input.design;
    if (input.prompt !== undefined) nextContent.prompt = input.prompt;
    if (input.composition !== undefined) {
      const selections = { ...nextContent.templateSelections };
      if (input.composition.trim()) selections.composition = input.composition.trim();
      else delete selections.composition;
      nextContent.templateSelections = Object.keys(selections).length ? selections : undefined;
    }
    if (input.referenceImageIds !== undefined) {
      const resolved = new ReferenceImageService(this.db, this.assets.media).resolve(
        asset.projectId,
        input.referenceImageIds,
      );
      nextContent.referenceImages = resolved.map(({ image }) => image);
    }
    const saved = this.assetDrafts.save({
      assetId: asset.id,
      expectedRevision: input.expectedRevision,
      content: assetEditableContent(nextContent),
    });
    this.notify({ type: 'asset.draft.updated', entityId: asset.id });
    return {
      assetId: asset.id,
      draftRevision: saved.revision,
      name: saved.content.name,
      summary: assetSummary(saved.content),
      design: saved.content.design ?? '',
      prompt: saved.content.prompt,
      templateSelections: saved.content.templateSelections,
    };
  }

  /** 更新角色的特点和默认音色（这两项直接保存在正式角色素材上，不走草稿）。 */
  updateCharacterProfile(rawInput: unknown) {
    const input = updateCharacterProfileSchema.parse(rawInput);
    assert(
      input.traits !== undefined || input.defaultVoiceAssetId !== undefined,
      'INVALID_INPUT',
      '请至少提供 traits 或 defaultVoiceAssetId 中的一项。',
    );
    let updated = this.db.require<Asset>('asset', input.assetId);
    let revision = input.expectedRevision;
    if (input.traits !== undefined) {
      updated = this.assets.updateTraits({
        assetId: input.assetId,
        expectedRevision: revision,
        traits: input.traits,
      });
      revision = updated.revision;
    }
    if (input.defaultVoiceAssetId !== undefined) {
      updated = this.assets.setDefaultVoice({
        assetId: input.assetId,
        expectedRevision: revision,
        voiceAssetId: input.defaultVoiceAssetId || undefined,
      });
    }
    this.notify({ type: 'asset.updated', entityId: updated.id });
    return {
      assetId: updated.id,
      name: updated.name,
      traits: updated.traits ?? '',
      defaultVoiceAssetId: updated.defaultVoiceAssetId,
      revision: updated.revision,
    };
  }

  /** 把本集素材升级为项目共享素材，原视频中的引用与归属记录仍保留。 */
  shareAsset(rawInput: unknown) {
    const input = shareAssetSchema.parse(rawInput);
    const shared = this.assets.share(input);
    this.notify({ type: 'asset.shared', entityId: shared.id });
    return {
      assetId: shared.id,
      name: shared.name,
      scope: 'shared' as const,
      originVideoId: shared.originVideoId,
      revision: shared.revision,
    };
  }

  /** 导入本机图片：作为某素材的候选版本，或加入项目参考图库供草稿引用。 */
  async importAssetImage(rawInput: unknown) {
    const input = importAssetImageSchema.parse(rawInput);
    if (input.target === 'version') {
      const asset = this.db.require<Asset>('asset', input.assetId);
      assert(
        !asset.deletedAt && isLibraryImageType(asset.type),
        'INVALID_ASSET',
        '请选择素材库中的图片。',
      );
      const draft = this.assetDrafts.get({ assetId: asset.id });
      const version = await this.assets.addVersion(asset.id, input.path, undefined, draft.content);
      this.notify({ type: 'asset.updated', entityId: asset.id });
      return {
        target: 'version' as const,
        assetId: asset.id,
        versionId: version.id,
        fileId: version.fileId,
      };
    }
    const images = await new ReferenceImageService(this.db, this.assets.media).upload({
      projectId: input.projectId,
      paths: input.paths,
    });
    return {
      target: 'reference' as const,
      projectId: input.projectId,
      referenceImages: images.map((image) => ({
        id: image.id,
        name: image.name,
        fileId: image.fileId,
      })),
    };
  }

  /** 导入本机音频或视频音轨为音频素材（音色、BGM、音效）的新版本；首版自动采用，后续可通过 adopt=true 直接采用。 */
  async importAssetAudio(rawInput: unknown) {
    const input = importAssetAudioSchema.parse(rawInput);
    assert(this.voiceAssets, 'INVALID_ASSET_TYPE', '当前环境不支持导入音频素材。');
    const version = await this.voiceAssets.importVoice({
      assetId: input.assetId,
      path: input.path,
      startSeconds: input.startSeconds,
      endSeconds: input.endSeconds,
    });
    let latestAsset = this.db.require<Asset>('asset', input.assetId);
    if (input.adopt && latestAsset.adoptedVersionId !== version.id) {
      latestAsset = this.voiceAssets.adoptVoice({
        assetId: latestAsset.id,
        versionId: version.id,
        expectedRevision: latestAsset.revision,
      });
      this.notify({ type: 'asset.adopted', entityId: latestAsset.id });
    } else {
      this.notify({ type: 'asset.updated', entityId: latestAsset.id });
    }
    return {
      assetId: latestAsset.id,
      type: latestAsset.type,
      versionId: version.id,
      fileId: version.fileId,
      durationSeconds: version.durationSeconds,
      sourceRange: version.sourceRange,
      adopted: latestAsset.adoptedVersionId === version.id,
      revision: latestAsset.revision,
    };
  }

  private resolveSchemeId(projectId?: string, videoId?: string): string | undefined {
    if (videoId) return videoSchemeId(this.db, videoId);
    if (projectId) return this.db.require<Project>('project', projectId).creativeSchemeId;
    return undefined;
  }

  /** 采用素材的一个已保存版本（图片、音色、BGM 或音效），使其成为当前正式版本并通知界面刷新。 */
  adoptAssetVersion(rawInput: unknown) {
    const input = adoptAssetVersionSchema.parse(rawInput);
    const asset = this.db.require<Asset>('asset', input.assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '素材已删除。');
    const expectedRevision = input.expectedRevision ?? asset.revision;
    let adopted: Asset;
    if (isAudioAsset(asset)) {
      assert(this.voiceAssets, 'INVALID_ASSET_TYPE', '当前环境不支持采用音频版本。');
      adopted = this.voiceAssets.adoptVoice({
        assetId: input.assetId,
        versionId: input.versionId,
        expectedRevision,
      });
    } else {
      adopted = this.assetDrafts.adopt({
        assetId: input.assetId,
        versionId: input.versionId,
        expectedRevision,
      });
    }
    this.notify({ type: 'asset.adopted', entityId: adopted.id });
    const version = this.db.get<AssetVersion>('asset_version', input.versionId)?.data;
    return {
      id: adopted.id,
      name: adopted.name,
      type: adopted.type,
      adoptedVersionId: adopted.adoptedVersionId,
      adoptedFileId: version?.fileId,
      revision: adopted.revision,
      updatedAt: adopted.updatedAt,
    };
  }

  private assetVersions(asset: Asset): AssetVersion[] {
    return this.db
      .list<AssetVersion>('asset_version')
      .filter(
        (version) =>
          version.projectId === asset.projectId &&
          (version.assetId === asset.id || version.id === asset.sourceAssetVersionId),
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  private summarizeAsset(asset: Asset, allVersions: AssetVersion[]) {
    const versions = allVersions.filter(
      (version) => version.assetId === asset.id || version.id === asset.sourceAssetVersionId,
    );
    const adopted = versions.find((version) => version.id === asset.adoptedVersionId);
    const storedDraft = isLibraryImageType(asset.type)
      ? this.db.get('asset_draft', `asset-draft:${asset.id}`)
      : undefined;
    return {
      id: asset.id,
      projectId: asset.projectId,
      videoId: asset.videoId,
      originVideoId: asset.originVideoId,
      scope: asset.videoId ? ('episode' as const) : ('shared' as const),
      type: asset.type,
      name: asset.name,
      summary: assetSummary(asset),
      traits: asset.type === 'character' ? (asset.traits ?? '') : undefined,
      defaultVoiceAssetId: asset.type === 'character' ? asset.defaultVoiceAssetId : undefined,
      adoptedVersionId: asset.adoptedVersionId,
      adoptedFileId: adopted?.fileId,
      ...(adopted?.durationSeconds !== undefined
        ? { durationSeconds: adopted.durationSeconds }
        : {}),
      versionCount: versions.length,
      hasDraft: Boolean(storedDraft),
      revision: asset.revision,
      updatedAt: asset.updatedAt,
    };
  }
}
