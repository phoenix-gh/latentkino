/**
 * 音频素材服务（音色、BGM、音效）：将本地音频/视频或项目视频结果保存为带版本的音频素材。
 *
 * - 音色（voice）：统一截取并转成单声道 44.1kHz wav，保证提交给 ComfyUI 的参考音频格式稳定。
 * - BGM 与音效（bgm / sfx）：保留原始立体声；整条音频文件直接导入原文件不重编码，
 *   从视频提取或按区间截取时保留原始声道数导出 wav，供剪辑工作台直接拖入配乐/音效轨。
 * - 首个版本自动采用；之后的版本由用户试听后手动采用。
 */
import { randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { mkdir, unlink } from 'node:fs/promises';
import type { StudioDb } from '../../storage/database';
import { MIME } from '../../storage/media-store';
import { probeAudioSource, resolveToolPath, runMediaTool } from '../media/process';
import {
  isAudioAsset,
  isAudioMediaAssetType,
  isVoiceAsset,
  type AudioMediaAssetType,
} from '../../shared/asset-content';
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

interface PartialVoiceRange {
  startSeconds?: number;
  endSeconds?: number;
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
   * 本地文件先把整条音轨提取成 wav 存入媒体目录（保留原始声道供 BGM/音效立体声截取）；
   * 视频结果直接使用结果文件并显示画面。没有音轨时直接报错，不让用户白拖选区。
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
    const file = await this.extractToMedia(input.path, { category: '缓存' }, { mono: false });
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
   * 明确没有音轨的结果不列出；生成结果和共享音频在剪辑素材里的副本不重复列出。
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
        .filter((source) => !source.resultId && !source.sharedAssetId && source.hasAudio);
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

  /**
   * 导入本地音频/视频或已准备媒体文件作为音频素材版本。
   * 省略 startSeconds / endSeconds 时整条导入（BGM/音效纯音频保留原文件格式与立体声）。
   */
  async importVoice(
    input: { assetId: string; path?: string; fileId?: string } & PartialVoiceRange,
  ): Promise<AssetVersion> {
    const sourcePath = input.fileId ? this.assets.media.resolve(input.fileId) : input.path;
    assert(sourcePath, 'INVALID_PATH', '请选择音频或视频文件。');
    const range = this.parseOptionalRange(input);
    const version = await this.createVersion(input.assetId, sourcePath, range, {});
    if (input.fileId) await this.discardPreparedSource({ fileId: input.fileId });
    return version;
  }

  /** 批量上传本地音频文件，直接新建项目共享的 BGM 或音效素材并自动采纳首个版本。 */
  async uploadAudioAssets(input: {
    projectId: string;
    type: AudioMediaAssetType;
    paths: string[];
  }): Promise<Asset[]> {
    this.db.require('project', input.projectId);
    assert(
      isAudioMediaAssetType(input.type),
      'INVALID_ASSET_TYPE',
      '批量上传音频仅支持 BGM 和音效。',
    );
    assert(input.paths.length > 0, 'INVALID_PATH', '请选择音频文件。');
    const fallbackName = input.type === 'bgm' ? '新 BGM' : '新音效';
    const createdAssets: Asset[] = [];
    for (const filePath of input.paths) {
      // 先探测音轨有效，再建素材记录，避免无效文件留下空素材。
      const probed = await probeAudioSource(filePath);
      assert(probed.hasAudio && probed.durationSeconds > 0, 'VOICE_NO_AUDIO', '所选文件没有音轨。');
      const title = basename(filePath, extname(filePath)).trim() || fallbackName;
      const asset = this.assets.create({
        projectId: input.projectId,
        type: input.type,
        name: title,
      });
      await this.createVersion(asset.id, filePath, undefined, {});
      createdAssets.push(this.db.require<Asset>('asset', asset.id));
    }
    return createdAssets;
  }

  async clipVoiceFromResult(
    input: { assetId: string; resultId: string } & VoiceRange,
  ): Promise<AssetVersion> {
    const result = this.db.require<GenerationResult>('result', input.resultId);
    const asset = this.requireAudioAsset(input.assetId);
    assert(result.projectId === asset.projectId, 'PROJECT_MISMATCH');
    return this.createVersion(input.assetId, this.sourcePath(input), input, {
      sourceJobId: result.jobId,
      sourceResultId: result.id,
    });
  }

  /** 音频素材资料不影响已保存音频版本，直接写入正式素材，不经过草稿。 */
  updateVoiceProfile(input: {
    assetId: string;
    expectedRevision: number;
    name: string;
    description: string;
    voiceTranscript?: string;
    voiceLanguage?: string;
  }): Asset {
    return this.db.transaction(() => {
      const asset = this.requireAudioAsset(input.assetId);
      const voice = isVoiceAsset(asset);
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        voice ? '素材已更新，请刷新后再保存音色资料。' : '素材已更新，请刷新后再保存音频资料。',
      );
      assert(input.name.trim(), 'INVALID_NAME', voice ? '请输入音色名称。' : '请输入素材名称。');
      const nextTranscript =
        voice && input.voiceTranscript?.trim() ? input.voiceTranscript : undefined;
      const nextLanguage =
        voice && input.voiceLanguage?.trim() ? input.voiceLanguage.trim() : undefined;
      return this.db.put(
        'asset',
        asset.id,
        {
          ...asset,
          name: input.name.trim(),
          description: input.description,
          voiceTranscript: nextTranscript,
          voiceLanguage: nextLanguage,
        },
        asset.revision,
      ).data;
    });
  }

  adoptVoice(input: { assetId: string; versionId: string; expectedRevision: number }): Asset {
    return this.db.transaction(() => {
      const asset = this.requireAudioAsset(input.assetId);
      assert(
        asset.revision === input.expectedRevision,
        'REVISION_CONFLICT',
        '素材已更新，请刷新后再采用。',
      );
      const version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(version.assetId === asset.id, 'INVALID_SOURCE', '音频不属于当前素材。');
      return this.db.put(
        'asset',
        asset.id,
        { ...asset, adoptedVersionId: version.id },
        asset.revision,
      ).data;
    });
  }

  private requireAudioAsset(assetId: string): Asset {
    const asset = this.db.require<Asset>('asset', assetId);
    assert(!asset.deletedAt, 'ASSET_DELETED', '资产已删除。');
    assert(
      isAudioAsset(asset),
      'INVALID_ASSET_TYPE',
      '只有音频素材（音色、BGM、音效）可以保存音频版本。',
    );
    return asset;
  }

  private parseOptionalRange(input: PartialVoiceRange): VoiceRange | undefined {
    const hasStart = input.startSeconds !== undefined;
    const hasEnd = input.endSeconds !== undefined;
    if (!hasStart && !hasEnd) return undefined;
    assert(hasStart && hasEnd, 'VOICE_INVALID_RANGE', '截取音频时需要同时提供起点和终点时间。');
    return {
      startSeconds: input.startSeconds as number,
      endSeconds: input.endSeconds as number,
    };
  }

  private sourcePath(input: { path?: string; resultId?: string }): string {
    if (input.resultId) {
      const result = this.db.require<GenerationResult>('result', input.resultId);
      return this.assets.media.resolve(result.fileId);
    }
    assert(input.path, 'INVALID_PATH', '请选择音频或视频文件。');
    return input.path;
  }

  /**
   * 提取音轨（可截取区间）并导出 wav 存入媒体目录。
   * 音色需要单声道 44.1kHz wav；BGM 和音效保留源声道（立体声），不降为单声道。
   */
  private async extractToMedia(
    sourcePath: string,
    owner: MediaOwner | undefined,
    options: { range?: VoiceRange; mono: boolean },
  ): Promise<MediaFile> {
    await mkdir(this.assets.media.root, { recursive: true });
    const outputPath = join(this.assets.media.root, `audio-${randomUUID()}.wav`);
    const rangeArgs = options.range
      ? ['-ss', String(options.range.startSeconds), '-to', String(options.range.endSeconds)]
      : [];
    const channelArgs = options.mono ? ['-ac', '1'] : [];
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        ...rangeArgs,
        '-i',
        sourcePath,
        '-vn',
        ...channelArgs,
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
    range: VoiceRange | undefined,
    origin: { sourceJobId?: string; sourceResultId?: string },
  ): Promise<AssetVersion> {
    const audioAsset = this.requireAudioAsset(assetId);
    const source = await probeAudioSource(sourcePath);
    assert(source.hasAudio && source.durationSeconds > 0, 'VOICE_NO_AUDIO', '所选文件没有音轨。');
    if (range) {
      assert(
        Number.isFinite(range.startSeconds) &&
          Number.isFinite(range.endSeconds) &&
          range.startSeconds >= 0 &&
          range.endSeconds > range.startSeconds &&
          range.endSeconds <= source.durationSeconds + RANGE_TOLERANCE_SECONDS,
        'VOICE_INVALID_RANGE',
        '截取区间无效，请重新选择起止时间。',
      );
    }
    const owner = this.assets.media.owner(audioAsset);
    const extension = extname(sourcePath).toLowerCase();
    const isDirectAudioFile =
      !range &&
      !isVoiceAsset(audioAsset) &&
      !source.hasVideo &&
      !!MIME[extension]?.startsWith('audio/');
    // BGM/音效整条导入纯音频文件时直接入库原文件，避免无谓重编码与体积膨胀。
    const file = isDirectAudioFile
      ? await this.assets.media.importFile(sourcePath, owner)
      : await this.extractToMedia(sourcePath, owner, { range, mono: isVoiceAsset(audioAsset) });
    const clip = isDirectAudioFile
      ? source
      : await probeAudioSource(this.assets.media.resolve(file.id));
    // 截取与转码是异步的，写入版本前重新读取素材，避免覆盖期间的其他修改。
    return this.db.transaction(() => {
      const created = this.assets.addFileVersion(assetId, file.id, origin.sourceJobId, null);
      const version = this.db.put(
        'asset_version',
        created.id,
        {
          ...created,
          sourceResultId: origin.sourceResultId,
          ...(range
            ? { sourceRange: { startSeconds: range.startSeconds, endSeconds: range.endSeconds } }
            : {}),
          durationSeconds: clip.durationSeconds,
        },
        created.revision,
      ).data as AssetVersion;
      const asset = this.requireAudioAsset(assetId);
      if (!asset.adoptedVersionId)
        this.db.put('asset', asset.id, { ...asset, adoptedVersionId: version.id }, asset.revision);
      return version;
    });
  }
}
