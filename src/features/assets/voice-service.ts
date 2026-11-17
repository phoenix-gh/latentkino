/**
 * 音色素材：把一段干净的参考音频保存为带版本的素材，供 Reference 视频生成时作为角色音色参考。
 *
 * 来源可以是音频文件、视频文件（提取音轨）或本项目的视频生成结果；
 * 统一截取区间并转成单声道 wav，保证提交给 ComfyUI 的格式稳定。
 * 首个版本自动采用；之后的版本由用户试听后手动采用。
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, unlink } from 'node:fs/promises';
import type { StudioDb } from '../../storage/database';
import { probeAudioSource, resolveToolPath, runMediaTool } from '../media/process';
import { isVoiceAsset } from '../../shared/asset-content';
import {
  assert,
  type Asset,
  type AssetVersion,
  type GenerationResult,
  type MediaFile,
  type MediaOwner,
  type Segment,
  type Video,
} from '../../shared/domain';
import type { EditSource } from '../editing/types';
import type { AssetService } from './service';

/** 截取终点允许略超过源时长，吸收 ffprobe 与界面拖柄的取整误差。 */
const RANGE_TOLERANCE_SECONDS = 0.05;

/** 截取弹窗的来源选项；resultId 存在时版本记录生成结果来源。 */
export interface VoiceSourceOption {
  key: string;
  fileId: string;
  resultId?: string;
  title: string;
  createdAt: string;
  isVideo: boolean;
}

interface VoiceRange {
  startSeconds: number;
  endSeconds: number;
}

export class VoiceAssetService {
  /**
   * 本次运行中为截取弹窗临时提取的整轨音频。截取完成或放弃后删除，
   * 只有这里登记过的文件才会被删除，视频结果和剪辑素材不受影响。
   */
  private preparedFileIds = new Set<string>();

  constructor(
    private db: StudioDb,
    private assets: AssetService,
  ) {}

  /**
   * 截取弹窗打开前准备来源：渲染进程只能按媒体文件编号播放和画波形，
   * 本地文件先把整条音轨提取成 wav 存入媒体目录；视频结果直接使用结果文件并显示画面。
   * 没有音轨时直接报错，不让用户白拖选区。
   */
  async prepareVoiceSource(input: {
    path?: string;
    resultId?: string;
    fileId?: string;
  }): Promise<{ fileId: string; durationSeconds: number; isVideo: boolean }> {
    if (input.fileId) {
      const file = this.db.require<MediaFile>('file', input.fileId);
      const source = await probeAudioSource(this.assets.media.resolve(file.id));
      assert(source.hasAudio, 'VOICE_NO_AUDIO', '所选素材没有音轨。');
      return {
        fileId: file.id,
        durationSeconds: source.durationSeconds,
        isVideo: file.mime.startsWith('video/'),
      };
    }
    if (input.resultId) {
      const result = this.db.require<GenerationResult>('result', input.resultId);
      const source = await probeAudioSource(this.assets.media.resolve(result.fileId));
      assert(source.hasAudio, 'VOICE_NO_AUDIO', '所选视频没有音轨。');
      return { fileId: result.fileId, durationSeconds: source.durationSeconds, isVideo: true };
    }
    assert(input.path, 'INVALID_PATH', '请选择音频或视频文件。');
    const source = await probeAudioSource(input.path);
    assert(source.hasAudio, 'VOICE_NO_AUDIO', '所选文件没有音轨。');
    const file = await this.extractToMedia(input.path, { category: '缓存' });
    this.preparedFileIds.add(file.id);
    return { fileId: file.id, durationSeconds: source.durationSeconds, isVideo: false };
  }

  /** 截取弹窗关闭时调用：删除临时整轨音频；不是本服务准备的文件直接忽略。 */
  async discardPreparedSource(input: { fileId: string }): Promise<void> {
    if (!this.preparedFileIds.has(input.fileId)) return;
    this.preparedFileIds.delete(input.fileId);
    const usedByVersion = this.db
      .list<AssetVersion>('asset_version')
      .some((version) => version.fileId === input.fileId);
    if (usedByVersion) return;
    const path = this.assets.media.resolve(input.fileId);
    this.db.remove('file', input.fileId);
    await unlink(path).catch(() => {});
  }

  /**
   * 「从视频截取」可选的来源：本项目各视频的生成结果，以及剪辑里导入的音视频素材。
   * 明确没有音轨的结果不列出；生成结果在剪辑素材里的副本不重复列出。
   */
  listVoiceSources(input: { projectId: string }): VoiceSourceOption[] {
    const videos = this.db.list<Video>('video', input.projectId);
    const options: VoiceSourceOption[] = [];
    for (const video of videos) {
      const segments = new Map(
        this.db.list<Segment>('segment', video.id).map((segment) => [segment.id, segment]),
      );
      const results = this.db
        .list<GenerationResult>('result')
        .filter((result) => result.videoId === video.id && result.info?.hasAudio !== false);
      for (const result of results) {
        const segmentTitle = result.segmentId ? segments.get(result.segmentId)?.title : undefined;
        options.push({
          key: `result-${result.id}`,
          fileId: result.fileId,
          resultId: result.id,
          title: [video.title, segmentTitle].filter(Boolean).join(' · '),
          createdAt: result.createdAt,
          isVideo: true,
        });
      }
      const imported = this.db
        .list<EditSource>('edit_source', video.id)
        .filter((source) => !source.resultId && source.hasAudio);
      for (const source of imported)
        options.push({
          key: `source-${source.id}`,
          fileId: source.fileId,
          title: `${video.title} · ${source.title}`,
          createdAt: source.createdAt,
          isVideo: source.kind === 'video',
        });
    }
    return options.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  /** path 为本地音频或视频文件；fileId 为 prepareVoiceSource 准备好的媒体文件。 */
  async importVoice(
    input: { assetId: string; path?: string; fileId?: string } & VoiceRange,
  ): Promise<AssetVersion> {
    const sourcePath = input.fileId ? this.assets.media.resolve(input.fileId) : input.path;
    assert(sourcePath, 'INVALID_PATH', '请选择音频或视频文件。');
    const version = await this.createVersion(input.assetId, sourcePath, input, {});
    if (input.fileId) await this.discardPreparedSource({ fileId: input.fileId });
    return version;
  }

  async clipVoiceFromResult(
    input: { assetId: string; resultId: string } & VoiceRange,
  ): Promise<AssetVersion> {
    const result = this.db.require<GenerationResult>('result', input.resultId);
    const asset = this.requireVoice(input.assetId);
    assert(result.projectId === asset.projectId, 'PROJECT_MISMATCH');
    return this.createVersion(input.assetId, this.sourcePath(input), input, {
      sourceJobId: result.jobId,
      sourceResultId: result.id,
    });
  }

  /** 音色资料不影响已截取的音频，直接写入正式素材，不经过草稿。 */
  updateVoiceProfile(input: {
    assetId: string;
    expectedRevision: number;
    name: string;
    description: string;
    voiceTranscript: string;
    voiceLanguage: string;
  }): Asset {
    return this.db.transaction(() => {
      const asset = this.requireVoice(input.assetId);
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再保存音色资料。',
      );
      assert(input.name.trim(), 'INVALID_NAME', '请输入音色名称。');
      return this.db.put(
        'asset',
        asset.id,
        {
          ...asset,
          name: input.name.trim(),
          description: input.description,
          voiceTranscript: input.voiceTranscript.trim() ? input.voiceTranscript : undefined,
          voiceLanguage: input.voiceLanguage.trim() ? input.voiceLanguage.trim() : undefined,
        },
        asset.revision,
      ).data;
    });
  }

  adoptVoice(input: { assetId: string; versionId: string; expectedRevision: number }): Asset {
    return this.db.transaction(() => {
      const asset = this.requireVoice(input.assetId);
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再采用。',
      );
      const version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(version.assetId === asset.id, 'INVALID_SOURCE', '音频不属于当前音色。');
      return this.db.put(
        'asset',
        asset.id,
        { ...asset, adoptedVersionId: version.id },
        asset.revision,
      ).data;
    });
  }

  private requireVoice(assetId: string): Asset {
    const asset = this.db.require<Asset>('asset', assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(isVoiceAsset(asset), 'INVALID_ASSET_TYPE', '只有音色素材可以保存参考音频。');
    return asset;
  }

  private sourcePath(input: { path?: string; resultId?: string }): string {
    if (input.resultId) {
      const result = this.db.require<GenerationResult>('result', input.resultId);
      return this.assets.media.resolve(result.fileId);
    }
    assert(input.path, 'INVALID_PATH', '请选择音频或视频文件。');
    return input.path;
  }

  /** 提取音轨（可截取区间）并转成单声道 wav 存入媒体目录。 */
  private async extractToMedia(
    sourcePath: string,
    owner: MediaOwner | undefined,
    range?: VoiceRange,
  ): Promise<MediaFile> {
    await mkdir(this.assets.media.root, { recursive: true });
    const outputPath = join(this.assets.media.root, `voice-${randomUUID()}.wav`);
    const rangeArgs = range
      ? ['-ss', String(range.startSeconds), '-to', String(range.endSeconds)]
      : [];
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        ...rangeArgs,
        '-i',
        sourcePath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '44100',
        '-c:a',
        'pcm_s16le',
        outputPath,
      ]);
      return await this.assets.media.importFile(outputPath, owner);
    } finally {
      await unlink(outputPath).catch(() => {});
    }
  }

  private async createVersion(
    assetId: string,
    sourcePath: string,
    range: VoiceRange,
    origin: { sourceJobId?: string; sourceResultId?: string },
  ): Promise<AssetVersion> {
    const voiceAsset = this.requireVoice(assetId);
    const source = await probeAudioSource(sourcePath);
    assert(source.hasAudio, 'VOICE_NO_AUDIO', '所选文件没有音轨。');
    assert(
      Number.isFinite(range.startSeconds) &&
        Number.isFinite(range.endSeconds) &&
        range.startSeconds >= 0 &&
        range.endSeconds > range.startSeconds &&
        range.endSeconds <= source.durationSeconds + RANGE_TOLERANCE_SECONDS,
      'VOICE_INVALID_RANGE',
      '截取区间无效，请重新选择起止时间。',
    );
    const file = await this.extractToMedia(sourcePath, this.assets.media.owner(voiceAsset), range);
    const clip = await probeAudioSource(this.assets.media.resolve(file.id));
    // 截取与转码是异步的，写入版本前重新读取素材，避免覆盖期间的其他修改。
    return this.db.transaction(() => {
      const created = this.assets.addFileVersion(assetId, file.id, origin.sourceJobId, null);
      const version = this.db.put(
        'asset_version',
        created.id,
        {
          ...created,
          sourceResultId: origin.sourceResultId,
          sourceRange: { startSeconds: range.startSeconds, endSeconds: range.endSeconds },
          durationSeconds: clip.durationSeconds,
        },
        created.revision,
      ).data as AssetVersion;
      const asset = this.requireVoice(assetId);
      if (!asset.adoptedVersionId)
        this.db.put('asset', asset.id, { ...asset, adoptedVersionId: version.id }, asset.revision);
      return version;
    });
  }
}
