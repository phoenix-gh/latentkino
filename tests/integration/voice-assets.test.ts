import { expect, test } from 'vitest';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { VoiceAssetService } from '../../src/features/assets/voice-service';
import { isDesignAsset } from '../../src/shared/asset-content';
import type { AssetVersion, GenerationResult, MediaFile } from '../../src/shared/domain';

/** 用 ffmpeg 生成指定时长的正弦音频；withVideo 时生成带或不带音轨的视频。 */
async function makeMedia(
  directory: string,
  input: { seconds: number; kind: 'audio' | 'video-with-audio' | 'video-silent' },
) {
  const extension = input.kind === 'audio' ? '.wav' : '.mp4';
  const path = join(directory, randomUUID() + extension);
  const sine = ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${input.seconds}`];
  const color = ['-f', 'lavfi', '-i', `color=c=red:s=160x90:r=24:d=${input.seconds}`];
  const args =
    input.kind === 'audio'
      ? ['-y', ...sine, path]
      : input.kind === 'video-with-audio'
        ? ['-y', ...color, ...sine, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-shortest', path]
        : ['-y', ...color, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path];
  await runMediaTool(resolveToolPath('ffmpeg'), args);
  return path;
}

function voiceFixture(f: Parameters<Parameters<typeof withContinuousFixture>[0]>[0]) {
  const voices = new VoiceAssetService(f.db, f.assets);
  const voice = f.assets.create({
    projectId: f.project.id,
    type: 'voice',
    name: '小美的声音',
    description: '年轻女声，明亮',
  });
  return { voices, voice };
}

test('导入音频截取区间生成 wav 版本并自动采用首个版本', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const source = await makeMedia(f.root, { seconds: 8, kind: 'audio' });

    const version = await voices.importVoice({
      assetId: voice.id,
      path: source,
      startSeconds: 2,
      endSeconds: 5,
    });

    const file = f.db.require<MediaFile>('file', version.fileId);
    expect(file.mime).toBe('audio/wav');
    expect(version.durationSeconds).toBeGreaterThan(2.9);
    expect(version.durationSeconds).toBeLessThan(3.1);
    expect(version.sourceRange).toEqual({ startSeconds: 2, endSeconds: 5 });
    expect(f.db.require<{ adoptedVersionId?: string }>('asset', voice.id).adoptedVersionId).toBe(
      version.id,
    );

    const second = await voices.importVoice({
      assetId: voice.id,
      path: source,
      startSeconds: 0,
      endSeconds: 4,
    });
    expect(second.id).not.toBe(version.id);
    expect(f.db.require<{ adoptedVersionId?: string }>('asset', voice.id).adoptedVersionId).toBe(
      version.id,
    );
  }));

test('导入视频文件时提取音轨', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const source = await makeMedia(f.root, { seconds: 3, kind: 'video-with-audio' });

    const version = await voices.importVoice({
      assetId: voice.id,
      path: source,
      startSeconds: 0,
      endSeconds: 2,
    });

    expect(f.db.require<MediaFile>('file', version.fileId).mime).toBe('audio/wav');
  }));

test('从视频结果截取记录来源', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const source = await makeMedia(f.root, { seconds: 3, kind: 'video-with-audio' });
    const file = await f.assets.media.importFile(source);
    const job = f.db.put('job', randomUUID(), {
      projectId: f.project.id,
      videoId: f.video.id,
      status: 'succeeded',
      snapshot: {},
      correlationId: randomUUID(),
      sourceRevision: 0,
      resultIds: [],
    }).data as { id: string };
    const result = f.db.put('result', randomUUID(), {
      jobId: job.id,
      videoId: f.video.id,
      projectId: f.project.id,
      fileId: file.id,
    }).data as GenerationResult;

    const version = await voices.clipVoiceFromResult({
      assetId: voice.id,
      resultId: result.id,
      startSeconds: 0.5,
      endSeconds: 2.5,
    });

    expect(version).toMatchObject({
      sourceResultId: result.id,
      sourceJobId: job.id,
      sourceRange: { startSeconds: 0.5, endSeconds: 2.5 },
    });
  }));

test('无音轨或区间越界时报错且不生成版本', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const silent = await makeMedia(f.root, { seconds: 2, kind: 'video-silent' });
    const audio = await makeMedia(f.root, { seconds: 3, kind: 'audio' });
    const versionCount = () =>
      f.db.list<AssetVersion>('asset_version').filter((item) => item.assetId === voice.id).length;

    await expect(
      voices.importVoice({ assetId: voice.id, path: silent, startSeconds: 0, endSeconds: 1 }),
    ).rejects.toMatchObject({ code: 'VOICE_NO_AUDIO' });
    await expect(
      voices.importVoice({ assetId: voice.id, path: audio, startSeconds: 2, endSeconds: 2 }),
    ).rejects.toMatchObject({ code: 'VOICE_INVALID_RANGE' });
    await expect(
      voices.importVoice({ assetId: voice.id, path: audio, startSeconds: 1, endSeconds: 4 }),
    ).rejects.toMatchObject({ code: 'VOICE_INVALID_RANGE' });
    expect(versionCount()).toBe(0);
  }));

test('准备本地来源时提取整条音轨供截取弹窗试听', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const video = await makeMedia(f.root, { seconds: 3, kind: 'video-with-audio' });

    const source = await voices.prepareVoiceSource({ path: video });
    const preparedMime = f.db.require<MediaFile>('file', source.fileId).mime;
    const version = await voices.importVoice({
      assetId: voice.id,
      fileId: source.fileId,
      startSeconds: 1,
      endSeconds: 2,
    });

    expect(source.durationSeconds).toBeGreaterThan(2.9);
    expect(preparedMime).toBe('audio/wav');
    expect(version.durationSeconds).toBeGreaterThan(0.9);
  }));

test('准备视频结果来源时直接使用结果文件', () =>
  withContinuousFixture(async (f) => {
    const { voices } = voiceFixture(f);
    const video = await makeMedia(f.root, { seconds: 2, kind: 'video-with-audio' });
    const file = await f.assets.media.importFile(video);
    const result = f.db.put('result', randomUUID(), {
      jobId: randomUUID(),
      projectId: f.project.id,
      fileId: file.id,
    }).data as GenerationResult;

    const source = await voices.prepareVoiceSource({ resultId: result.id });

    expect(source).toMatchObject({ fileId: file.id, isVideo: true });
  }));

test('准备没有音轨的来源时报错', () =>
  withContinuousFixture(async (f) => {
    const { voices } = voiceFixture(f);
    const silent = await makeMedia(f.root, { seconds: 2, kind: 'video-silent' });

    await expect(voices.prepareVoiceSource({ path: silent })).rejects.toMatchObject({
      code: 'VOICE_NO_AUDIO',
    });
  }));

test('音色资料直接保存，只有音色素材可以保存', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);

    const saved = voices.updateVoiceProfile({
      assetId: voice.id,
      expectedRevision: voice.revision,
      name: '小美',
      description: '年轻女声，语速偏快',
      voiceTranscript: 'Hello there.',
      voiceLanguage: 'en',
    });

    expect(saved).toMatchObject({
      name: '小美',
      description: '年轻女声，语速偏快',
      voiceTranscript: 'Hello there.',
      voiceLanguage: 'en',
    });
    const character = f.assets.create({ projectId: f.project.id, type: 'character', name: 'A' });
    expect(() =>
      voices.updateVoiceProfile({
        assetId: character.id,
        expectedRevision: character.revision,
        name: 'A',
        description: '',
        voiceTranscript: '',
        voiceLanguage: '',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET_TYPE' }));
  }));

test('手动采用后续音色版本', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const source = await makeMedia(f.root, { seconds: 4, kind: 'audio' });
    await voices.importVoice({ assetId: voice.id, path: source, startSeconds: 0, endSeconds: 2 });
    const second = await voices.importVoice({
      assetId: voice.id,
      path: source,
      startSeconds: 1,
      endSeconds: 3,
    });
    const current = f.db.require<{ revision: number }>('asset', voice.id);

    const adopted = voices.adoptVoice({
      assetId: voice.id,
      versionId: second.id,
      expectedRevision: current.revision,
    });

    expect(adopted.adoptedVersionId).toBe(second.id);
  }));

test('音色素材出现在素材列表但不属于设计素材，也不能填写角色特点', () =>
  withContinuousFixture(async (f) => {
    const { voice } = voiceFixture(f);

    expect(f.assets.list(f.project.id).assets.map((asset) => asset.id)).toContain(voice.id);
    expect(isDesignAsset(voice)).toBe(false);
    expect(() =>
      f.assets.updateTraits({ assetId: voice.id, expectedRevision: voice.revision, traits: 'x' }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET_TYPE' }));
  }));

test('音色可以删除和提升为共享', () =>
  withContinuousFixture(async (f) => {
    const episodeVoice = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'voice',
      name: '本集音色',
    });

    const shared = f.assets.share({
      assetId: episodeVoice.id,
      expectedRevision: episodeVoice.revision,
    });
    const removed = f.assets.remove({ assetId: shared.id, revision: shared.revision });

    expect(shared.videoId).toBeUndefined();
    expect(removed.deletedAt).toBeTruthy();
  }));

test('截取来源列出本项目有音轨的视频结果和剪辑导入素材', () =>
  withContinuousFixture(async (f) => {
    const { voices } = voiceFixture(f);
    const video = await makeMedia(f.root, { seconds: 2, kind: 'video-with-audio' });
    const file = await f.assets.media.importFile(video);
    const result = f.db.put('result', randomUUID(), {
      jobId: randomUUID(),
      videoId: f.video.id,
      projectId: f.project.id,
      fileId: file.id,
      info: {
        width: 160,
        height: 90,
        durationSeconds: 2,
        fps: 24,
        videoCodec: 'h264',
        hasAudio: true,
      },
    }).data as GenerationResult;
    f.db.put('result', randomUUID(), {
      jobId: randomUUID(),
      videoId: f.video.id,
      projectId: f.project.id,
      fileId: file.id,
      info: {
        width: 160,
        height: 90,
        durationSeconds: 2,
        fps: 24,
        videoCodec: 'h264',
        hasAudio: false,
      },
    });
    f.db.put(
      'edit_source',
      randomUUID(),
      {
        videoId: f.video.id,
        fileId: file.id,
        title: '采访录音',
        kind: 'audio',
        durationUs: 2_000_000,
        hasAudio: true,
        defaultInUs: 0,
        defaultOutUs: 2_000_000,
      },
      undefined,
      f.video.id,
    );

    const sources = voices.listVoiceSources({ projectId: f.project.id });

    expect(sources).toHaveLength(2);
    expect(sources).toContainEqual(
      expect.objectContaining({ resultId: result.id, fileId: file.id, isVideo: true }),
    );
    expect(sources).toContainEqual(
      expect.objectContaining({
        title: expect.stringContaining('采访录音'),
        fileId: file.id,
        isVideo: false,
      }),
    );
  }));

test('准备媒体库已有文件作为来源', () =>
  withContinuousFixture(async (f) => {
    const { voices } = voiceFixture(f);
    const video = await makeMedia(f.root, { seconds: 2, kind: 'video-with-audio' });
    const file = await f.assets.media.importFile(video);

    const source = await voices.prepareVoiceSource({ fileId: file.id });

    expect(source).toMatchObject({ fileId: file.id, isVideo: true });
    expect(source.durationSeconds).toBeGreaterThan(1.9);
  }));

test('准备的整轨音频在截取完成或放弃后删除，不留在媒体目录', () =>
  withContinuousFixture(async (f) => {
    const { voices, voice } = voiceFixture(f);
    const audio = await makeMedia(f.root, { seconds: 3, kind: 'audio' });
    const fileExists = (fileId: string) => !!f.db.get('file', fileId);

    const used = await voices.prepareVoiceSource({ path: audio });
    await voices.importVoice({
      assetId: voice.id,
      fileId: used.fileId,
      startSeconds: 0,
      endSeconds: 2,
    });
    const abandoned = await voices.prepareVoiceSource({ path: audio });
    await voices.discardPreparedSource({ fileId: abandoned.fileId });

    expect(fileExists(used.fileId)).toBe(false);
    expect(fileExists(abandoned.fileId)).toBe(false);
  }));

test('放弃准备来源不会删除视频结果等已有文件', () =>
  withContinuousFixture(async (f) => {
    const { voices } = voiceFixture(f);
    const video = await makeMedia(f.root, { seconds: 2, kind: 'video-with-audio' });
    const file = await f.assets.media.importFile(video);

    const source = await voices.prepareVoiceSource({ fileId: file.id });
    await voices.discardPreparedSource({ fileId: source.fileId });

    expect(f.db.get('file', file.id)).toBeTruthy();
  }));
