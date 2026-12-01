import { isLibraryAsset, isSharedOnlyAssetType, isVoiceAsset } from '../../shared/asset-content';
import { randomUUID } from 'node:crypto';
import {
  RETENTION_LEVELS,
  normalizeReferenceRetention,
  supportsDefaultReferenceRetention,
  type ReferenceRetention,
} from '../../shared/reference-retention';
import { join } from 'node:path';
import { unlink } from 'node:fs/promises';
import { probeMedia, resolveToolPath, runMediaTool } from '../media/process';
import type { StudioDb } from '../../storage/database';
import { AssetTemplateService } from '../prompts/asset-template-service';
import { MediaStore } from '../../storage/media-store';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { assetEditableContent } from '../../shared/asset-editing';
import type { ImageCreation } from './image-types';
import {
  assert,
  type Asset,
  type AssetVersion,
  type AssetEditableContent,
  type Segment,
  type Video,
  type GenerationResult,
  type Job,
  type MediaFile,
} from '../../shared/domain';
export class AssetService {
  media: MediaStore;
  private tailFrames = new Map<string, Promise<{ asset: Asset; version: AssetVersion }>>();
  constructor(
    private db: StudioDb,
    mediaRoot: string,
  ) {
    this.media = new MediaStore(db, mediaRoot);
  }
  remove(input: { assetId: string; revision: number }): Asset {
    return this.db.transaction(() => {
      const asset = this.db.require<Asset>('asset', input.assetId);
      assert(
        asset.revision === input.revision,
        'REVISION_CONFLICT',
        '资产已更新，请刷新后再删除。',
      );
      assert(
        !asset.deletedAt && isLibraryAsset(asset),
        'INVALID_ASSET',
        '请选择未删除的素材库条目。',
      );
      assert(
        !this.db
          .list<Job>('job')
          .some((job) => job.assetId === asset.id && isJobFollowUpActive(job)),
        'ASSET_BUSY',
        '资产正在生成图片，请等待任务结束后再删除。',
      );
      const creations = this.db.list<ImageCreation>('image_creation');
      assert(
        !creations.some(
          (creation) =>
            creation.assetId === asset.id &&
            isJobFollowUpActive(
              creation.jobId ? this.db.require<Job>('job', creation.jobId) : creation,
            ),
        ),
        'ASSET_BUSY',
        '资产正在生成图片，请等待任务结束后再删除。',
      );
      // Keep version records and files so existing storyboard/video references remain valid.
      return this.db.put(
        'asset',
        asset.id,
        { ...asset, deletedAt: new Date().toISOString() },
        asset.revision,
      ).data;
    });
  }
  create(
    input: Pick<Asset, 'projectId' | 'type' | 'name'> & {
      brief?: string;
      description?: string;
      prompt?: string;
      videoId?: string;
      sourceAssetVersionId?: string;
      adoptedVersionId?: string;
      design?: Asset['design'];
      templateSelections?: Asset['templateSelections'];

      promptDesignRevision?: Asset['promptDesignRevision'];
      copyFromAssetId?: string;
    },
  ): Asset {
    this.db.require('project', input.projectId);
    assert(
      !isSharedOnlyAssetType(input.type) || !input.videoId,
      'INVALID_ASSET',
      input.type === 'other' ? '其他图片请存入项目共享素材。' : 'BGM 和音效请存入项目共享素材。',
    );
    if (input.videoId)
      assert(
        this.db.require<Video>('video', input.videoId).projectId === input.projectId,
        'PROJECT_MISMATCH',
      );
    if (input.sourceAssetVersionId) {
      const version = this.db.require<AssetVersion>('asset_version', input.sourceAssetVersionId),
        source = this.db.require<Asset>('asset', version.assetId);
      assert(
        version.projectId === input.projectId &&
          (!source.videoId || source.videoId === input.videoId),
        'PROJECT_MISMATCH',
      );
    }
    if (input.adoptedVersionId)
      assert(
        input.adoptedVersionId === input.sourceAssetVersionId,
        'INVALID_SOURCE',
        '复用图片请选择确定的来源版本。',
      );
    assert(input.name.trim(), 'INVALID_NAME', '请输入素材名称。');
    const copySource = input.copyFromAssetId
      ? this.db.require<Asset>('asset', input.copyFromAssetId)
      : undefined;
    assert(
      !copySource ||
        (!copySource.deletedAt &&
          copySource.projectId === input.projectId &&
          copySource.type === input.type &&
          (!copySource.videoId || copySource.videoId === input.videoId)),
      'INVALID_SOURCE',
      '只能复用当前项目中可访问的同类资产。',
    );
    // 归档只阻止新的绑定；经来源校验的副本继续引用原资产已经固定的版本。
    new AssetTemplateService(this.db).validateSelections(
      input.type,
      input.templateSelections,
      copySource?.templateSelections,
    );
    const { copyFromAssetId: _copyFromAssetId, ...assetInput } = input;
    return this.db.put(
      'asset',
      randomUUID(),
      { ...assetInput, originVideoId: undefined, prompt: input.prompt ?? '' },
      0,
      input.projectId,
    ).data;
  }
  save(input: Asset): Asset {
    const old = this.db.require<Asset>('asset', input.id);
    assert(!old.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(old.type === input.type, 'ASSET_TYPE_IMMUTABLE', '已有资产的类型不可变更。');
    new AssetTemplateService(this.db).validateSelections(
      input.type,
      input.templateSelections,
      old.templateSelections,
    );
    assert(
      old.projectId === input.projectId &&
        old.videoId === input.videoId &&
        old.originVideoId === input.originVideoId &&
        old.sourceAssetVersionId === input.sourceAssetVersionId,
      'PROJECT_MISMATCH',
    );
    if (input.adoptedVersionId) {
      const v = this.db.require<AssetVersion>('asset_version', input.adoptedVersionId);
      assert(
        v.projectId === old.projectId &&
          (v.assetId === old.id || v.id === old.sourceAssetVersionId),
        'INVALID_SOURCE',
        '图片不属于当前素材。',
      );
    }
    return this.db.put('asset', input.id, input, input.revision).data;
  }
  async addVersion(
    assetId: string,
    source: string,
    sourceJobId?: string,
    contentSnapshot?: AssetEditableContent,
  ): Promise<AssetVersion> {
    const asset = this.db.require<Asset>('asset', assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    if (!sourceJobId && contentSnapshot)
      assert(contentSnapshot.name.trim(), 'INVALID_NAME', '请填写素材名称后再导入图片。');
    const importSnapshot = sourceJobId
      ? undefined
      : structuredClone(contentSnapshot ?? assetEditableContent(asset));
    const file = await this.media.importFile(source, this.media.owner(asset));
    assert(file.mime.startsWith('image/'), 'INVALID_MEDIA', '参考素材必须是图片。');
    return this.addFileVersion(assetId, file.id, sourceJobId, importSnapshot);
  }
  addFileVersion(
    assetId: string,
    fileId: string,
    sourceJobId?: string,
    contentSnapshot?: AssetEditableContent | null,
  ): AssetVersion {
    const asset = this.db.require<Asset>('asset', assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    // 生成结果只能复制提交时的内容，任务结束时的素材或草稿可能已经继续编辑。
    // null 明确保留旧记录的快照缺失；undefined 才沿用导入时冻结正式内容的默认行为。
    const snapshot = sourceJobId
      ? this.db.require<Job>('job', sourceJobId).snapshot.assetContent
      : contentSnapshot === undefined
        ? assetEditableContent(asset)
        : contentSnapshot;
    return this.db.put(
      'asset_version',
      randomUUID(),
      {
        assetId,
        projectId: asset.projectId,
        fileId,
        sourceJobId,
        contentSnapshot: snapshot ? structuredClone(snapshot) : undefined,
      },
      0,
      assetId,
    ).data;
  }
  /** 角色特点不影响出图，直接写入正式素材，不需要重新生成或采纳图片。 */
  updateTraits(input: { assetId: string; expectedRevision: number; traits: string }): Asset {
    return this.db.transaction(() => {
      const asset = this.db.require<Asset>('asset', input.assetId);
      assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
      assert(asset.type === 'character', 'INVALID_ASSET_TYPE', '只有角色可以填写角色特点。');
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再保存角色特点。',
      );
      const traits = input.traits.trim() ? input.traits : undefined;
      return this.db.put('asset', asset.id, { ...asset, traits }, asset.revision).data;
    });
  }

  /**
   * 角色默认音色指向音色素材而不是版本：音色换采用版本时角色无需变动，也不产生新版本。
   * 共享角色只能引用共享音色，避免其他集引用到看不见的本集音色。
   */
  setDefaultVoice(input: {
    assetId: string;
    expectedRevision: number;
    voiceAssetId?: string;
  }): Asset {
    return this.db.transaction(() => {
      const character = this.db.require<Asset>('asset', input.assetId);
      assert(!character.deletedAt, 'ASSET_DELETED', '资产已删除。');
      assert(character.type === 'character', 'INVALID_ASSET_TYPE', '只有角色可以设置默认音色。');
      assert(
        character.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再设置音色。',
      );
      if (input.voiceAssetId) {
        const voice = this.db.get<Asset>('asset', input.voiceAssetId)?.data;
        assert(
          voice &&
            isVoiceAsset(voice) &&
            !voice.deletedAt &&
            voice.projectId === character.projectId &&
            (!voice.videoId || voice.videoId === character.videoId),
          'INVALID_VOICE',
          '请选择本项目中可用的音色。',
        );
      }
      return this.db.put(
        'asset',
        character.id,
        { ...character, defaultVoiceAssetId: input.voiceAssetId || undefined },
        character.revision,
      ).data;
    });
  }

  /**
   * 设置角色、场景、道具的默认参考方式与保留说明：
   * 引入为参考图时自动沿用，免去每次重复说明；不影响出图，直接写入正式素材。
   */
  setDefaultReferenceRetention(input: {
    assetId: string;
    expectedRevision: number;
    retention?: ReferenceRetention;
  }): Asset {
    return this.db.transaction(() => {
      const asset = this.db.require<Asset>('asset', input.assetId);
      assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
      assert(
        supportsDefaultReferenceRetention(asset.type),
        'INVALID_ASSET_TYPE',
        '只有图片素材（角色、场景、道具、其他）可以设置默认参考方式。',
      );
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再保存默认参考方式。',
      );
      if (input.retention) {
        assert(
          (RETENTION_LEVELS as readonly string[]).includes(input.retention.level),
          'INVALID_INPUT',
          '无效的参考方式。',
        );
      }
      const defaultReferenceRetention = normalizeReferenceRetention(input.retention, asset.type);
      return this.db.put('asset', asset.id, { ...asset, defaultReferenceRetention }, asset.revision)
        .data;
    });
  }

  share(input: { assetId: string; expectedRevision: number }): Asset {
    return this.db.transaction(() => {
      const source = this.db.require<Asset>('asset', input.assetId);
      assert(
        !source.deletedAt && isLibraryAsset(source),
        'INVALID_SOURCE',
        '请选择未删除的角色、场景、道具或音色。',
      );
      if (!source.videoId && source.originVideoId) return source;
      assert(source.videoId, 'INVALID_SOURCE', '请选择本集素材。');
      assert(
        source.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再升级。',
      );
      if (source.sourceAssetVersionId) {
        const version = this.db.require<AssetVersion>('asset_version', source.sourceAssetVersionId),
          owner = this.db.require<Asset>('asset', version.assetId);
        assert(
          version.projectId === source.projectId &&
            owner.projectId === source.projectId &&
            !owner.videoId,
          'INVALID_SOURCE',
          '请先将引用图片的来源素材升级为共享素材。',
        );
      }
      return this.db.put(
        'asset',
        source.id,
        { ...source, videoId: undefined, originVideoId: source.videoId },
        source.revision,
      ).data;
    });
  }
  list(projectId: string) {
    const assets = this.db
      .list<Asset>('asset', projectId)
      .filter((asset) => !asset.deletedAt && isLibraryAsset(asset) && !asset.videoId);
    const sharedIds = new Set(assets.map((asset) => asset.id));
    const linkedVersions = new Set(assets.map((asset) => asset.sourceAssetVersionId));
    const versions = this.db
      .list<AssetVersion>('asset_version')
      .filter(
        (version) =>
          version.projectId === projectId &&
          (sharedIds.has(version.assetId) || linkedVersions.has(version.id)),
      );
    // 独立图片工作流的任务没有 assetId，仍需返回已保存图片的来源任务才能确认候选成功。
    const sourceJobIds = new Set(versions.map((version) => version.sourceJobId));
    return {
      assets,
      jobs: this.db
        .list<Job>('job')
        .filter(
          (job) =>
            job.projectId === projectId &&
            ((!!job.assetId && sharedIds.has(job.assetId)) || sourceJobIds.has(job.id)),
        ),
      versions,
    };
  }
  private previousResult(input: { videoId: string; segmentId: string; sourceResultId: string }) {
    const video = this.db.require<Video>('video', input.videoId),
      segments = this.db
        .list<Segment>('segment', video.id)
        .filter((s) => s.active)
        .sort((a, b) => a.order - b.order),
      index = segments.findIndex((s) => s.id === input.segmentId);
    assert(index > 0, 'PREVIOUS_SEGMENT_REQUIRED', '当前段没有上一段可用。');
    const previous = segments[index - 1];
    assert(
      previous.adoptedResultId && previous.adoptedResultId === input.sourceResultId,
      'SOURCE_RESULT_CHANGED',
      '请先为上一段采用生成结果；若结果已变化，请重新打开素材选择。',
    );
    const result = this.db.require<GenerationResult>('result', input.sourceResultId),
      job = this.db.require<Job>('job', result.jobId),
      file = this.db.require<MediaFile>('file', result.fileId);
    assert(
      result.videoId === video.id &&
        result.segmentId === previous.id &&
        result.projectId === video.projectId &&
        job.status === 'succeeded' &&
        file.mime.startsWith('video/'),
      'INVALID_MEDIA',
      '上一段需要已成功生成并采用的视频。',
    );
    return { video, previous, result };
  }
  async previousTailFrame(input: { videoId: string; segmentId: string; sourceResultId: string }) {
    const source = this.previousResult(input),
      key = source.result.id;
    let task = this.tailFrames.get(key);
    if (!task) {
      task = this.extractTailFrame(source).finally(() => this.tailFrames.delete(key));
      this.tailFrames.set(key, task);
    }
    const value = await task;
    this.previousResult(input);
    return value;
  }
  private async extractTailFrame({
    video,
    previous,
    result,
  }: {
    video: Video;
    previous: Segment;
    result: GenerationResult;
  }) {
    const cached = this.db.get<{ assetId: string; versionId: string }>(
      'tail_frame_asset',
      `tail-frame-${result.id}`,
    )?.data;
    if (cached) {
      try {
        const asset = this.db.require<Asset>('asset', cached.assetId),
          version = this.db.require<AssetVersion>('asset_version', cached.versionId);
        this.media.resolve(version.fileId);
        return { asset, version };
      } catch {}
    }
    const source = this.media.resolve(result.fileId),
      info = await probeMedia(source),
      path = join(this.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-ss',
        String(Math.max(0, info.durationSeconds - Math.max(1, 2 / (info.fps || 24)))),
        '-i',
        source,
        '-map',
        '0:v:0',
        '-an',
        '-fps_mode',
        'passthrough',
        '-update',
        '1',
        path,
      ]);
      const file = await this.media.register(path, undefined, {
        projectId: video.projectId,
        videoId: video.id,
      });
      return this.db.transaction(() => {
        const asset = cached ? this.db.get<Asset>('asset', cached.assetId)?.data : undefined;
        const savedAsset =
          asset ??
          this.create({
            projectId: video.projectId,
            type: 'frame',
            name: `${previous.title} · 尾帧`,
            description: `从上一段已采用的视频提取的最后一帧，可作为下一段首帧。`,
            prompt: '',
          });
        const version = this.db.put(
          'asset_version',
          randomUUID(),
          {
            assetId: savedAsset.id,
            projectId: video.projectId,
            fileId: file.id,
            sourceJobId: result.jobId,
            sourceResultId: result.id,
            sourceFrame: 'last',
          },
          0,
          savedAsset.id,
        ).data as AssetVersion;
        this.db.put('tail_frame_asset', `tail-frame-${result.id}`, {
          assetId: savedAsset.id,
          versionId: version.id,
        });
        return { asset: savedAsset, version };
      });
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  }
}
