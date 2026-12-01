import { expect, test } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  createFrameFixture,
  seedResult,
  withContinuousFixture,
} from '../helpers/continuous-fixture';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { VoiceAssetService } from '../../src/features/assets/voice-service';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { EditingService } from '../../src/features/editing/service';
import { AgentAssetService } from '../../src/features/agent/asset-service';
import { AgentEditingService } from '../../src/features/agent/editing-service';
import { isAllowedMethod } from '../../src/shared/api';
import type { Asset, MediaFile } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

/** 用 ffmpeg 生成立体声音频或带立体声音轨的视频，供验证 BGM/音效保留立体声。 */
async function makeStereoMedia(
  directory: string,
  input: { name: string; seconds: number; kind: 'wav' | 'm4a' | 'mp4' },
) {
  const path = join(directory, `${input.name}.${input.kind}`);
  const stereoAudio = [
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=44100:duration=${input.seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=554:sample_rate=44100:duration=${input.seconds}`,
    '-filter_complex',
    '[0:a][1:a]amerge=inputs=2[a]',
  ];
  const args =
    input.kind === 'wav'
      ? ['-y', ...stereoAudio, '-map', '[a]', '-ac', '2', path]
      : input.kind === 'm4a'
        ? ['-y', ...stereoAudio, '-map', '[a]', '-ac', '2', '-c:a', 'aac', path]
        : [
            '-y',
            ...stereoAudio,
            '-f',
            'lavfi',
            '-i',
            `color=c=blue:s=160x90:r=24:d=${input.seconds}`,
            '-map',
            '2:v',
            '-map',
            '[a]',
            '-c:v',
            'libx264',
            '-pix_fmt',
            'yuv420p',
            '-ac',
            '2',
            '-shortest',
            path,
          ];
  await runMediaTool(resolveToolPath('ffmpeg'), args);
  return path;
}

/** 读取媒体文件首条音轨的声道数。 */
async function probeAudioChannels(filePath: string): Promise<number> {
  const output = await runMediaTool(resolveToolPath('ffprobe'), [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=channels',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  return Number(output.trim());
}

/** 采用首段视频结果，让本集满足进入剪辑的条件。 */
async function adoptFirstSegment(fixture: Fixture) {
  const segment = fixture.projects.workspace(fixture.video.id).segments[0];
  const result = await seedResult(
    fixture,
    segment.id,
    await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
  );
  fixture.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      adoptedResultId: result.id,
      adoptedSelection: { resultId: result.id, inUs: 0, outUs: 2_000_000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
  return segment;
}

test('BGM 与音效的新增 IPC 与 agent 路由均在白名单中', () => {
  expect(isAllowedMethod('voices.upload')).toBe(true);
  expect(isAllowedMethod('editing.useSharedAudio')).toBe(true);
  expect(isAllowedMethod('agent.importAssetAudio')).toBe(true);
});

test('BGM 和音效只允许存为项目共享素材，且不能绑定为角色默认音色', () =>
  withContinuousFixture(async (fixture) => {
    expect(() =>
      fixture.assets.create({
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'bgm',
        name: '本集配乐',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET' }));
    expect(() =>
      fixture.assets.create({
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'sfx',
        name: '本集音效',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET' }));

    const bgm = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'bgm',
      name: '轻快钢琴',
    });
    const sfx = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'sfx',
      name: '叮咚提示音',
    });
    const character = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '林晚',
    });

    const sharedIds = fixture.assets.list(fixture.project.id).assets.map((item) => item.id);
    expect(sharedIds).toContain(bgm.id);
    expect(sharedIds).toContain(sfx.id);
    expect(() =>
      fixture.assets.setDefaultVoice({
        assetId: character.id,
        expectedRevision: character.revision,
        voiceAssetId: bgm.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VOICE' }));
    expect(() =>
      fixture.assets.setDefaultVoice({
        assetId: character.id,
        expectedRevision: character.revision,
        voiceAssetId: sfx.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VOICE' }));
  }));

test('BGM/音效整条导入保留原格式与立体声，截取与视频提取也保留立体声，音色仍转单声道', () =>
  withContinuousFixture(async (fixture) => {
    const voices = new VoiceAssetService(fixture.db, fixture.assets);
    const stereoM4a = await makeStereoMedia(fixture.root, {
      name: 'theme-song',
      seconds: 4,
      kind: 'm4a',
    });
    const stereoVideo = await makeStereoMedia(fixture.root, {
      name: 'clip-video',
      seconds: 3,
      kind: 'mp4',
    });

    const bgm = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'bgm',
      name: '主题曲',
    });
    const wholeVersion = await voices.importVoice({ assetId: bgm.id, path: stereoM4a });
    const wholeFile = fixture.db.require<MediaFile>('file', wholeVersion.fileId);
    expect(wholeFile.mime).toBe('audio/mp4');
    expect(wholeFile.relativePath).toContain('BGM');
    expect(wholeVersion.sourceRange).toBeUndefined();
    expect(await probeAudioChannels(fixture.assets.media.resolve(wholeFile.id))).toBe(2);

    const clippedVersion = await voices.importVoice({
      assetId: bgm.id,
      path: stereoVideo,
      startSeconds: 0.5,
      endSeconds: 2.5,
    });
    const clippedFile = fixture.db.require<MediaFile>('file', clippedVersion.fileId);
    expect(clippedFile.mime).toBe('audio/wav');
    expect(clippedVersion.sourceRange).toEqual({ startSeconds: 0.5, endSeconds: 2.5 });
    expect(await probeAudioChannels(fixture.assets.media.resolve(clippedFile.id))).toBe(2);

    const voice = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'voice',
      name: '旁白音色',
    });
    const voiceVersion = await voices.importVoice({
      assetId: voice.id,
      path: stereoM4a,
      startSeconds: 0,
      endSeconds: 2,
    });
    expect(await probeAudioChannels(fixture.assets.media.resolve(voiceVersion.fileId))).toBe(1);

    const uploadedSfx = await voices.uploadAudioAssets({
      projectId: fixture.project.id,
      type: 'sfx',
      paths: [stereoM4a],
    });
    expect(uploadedSfx).toHaveLength(1);
    expect(uploadedSfx[0]).toMatchObject({
      type: 'sfx',
      name: 'theme-song',
    });
    expect(uploadedSfx[0].adoptedVersionId).toBeTruthy();
    const sfxFile = fixture.db.require<MediaFile>(
      'file',
      fixture.db.require<{ fileId: string }>('asset_version', uploadedSfx[0].adoptedVersionId!)
        .fileId,
    );
    expect(sfxFile.relativePath).toContain('音效');
  }));

test('BGM/音效资料编辑不保存音色语言或逐字文本，支持手动切换版本', () =>
  withContinuousFixture(async (fixture) => {
    const voices = new VoiceAssetService(fixture.db, fixture.assets);
    const wav = await makeStereoMedia(fixture.root, { name: 'pop', seconds: 2, kind: 'wav' });
    const sfx = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'sfx',
      name: '旧音效',
    });
    const first = await voices.importVoice({ assetId: sfx.id, path: wav });
    const second = await voices.importVoice({
      assetId: sfx.id,
      path: wav,
      startSeconds: 0,
      endSeconds: 1,
    });

    const current = fixture.db.require<Asset>('asset', sfx.id);
    const updated = voices.updateVoiceProfile({
      assetId: sfx.id,
      expectedRevision: current.revision,
      name: '气泡弹出',
      description: '用于字幕弹出提示',
      voiceLanguage: 'zh',
      voiceTranscript: '不应保存',
    });
    expect(updated).toMatchObject({
      name: '气泡弹出',
      description: '用于字幕弹出提示',
      voiceLanguage: undefined,
      voiceTranscript: undefined,
    });

    const adopted = voices.adoptVoice({
      assetId: sfx.id,
      versionId: second.id,
      expectedRevision: updated.revision,
    });
    expect(adopted.adoptedVersionId).toBe(second.id);
    expect(first.id).not.toBe(second.id);
  }));

test('剪辑服务列出共享 BGM/音效并直接复用同一磁盘文件，不重复创建来源', () =>
  withContinuousFixture(async (fixture) => {
    await adoptFirstSegment(fixture);
    const voices = new VoiceAssetService(fixture.db, fixture.assets);
    const editing = new EditingService(
      fixture.db,
      fixture.projects,
      fixture.assets.media,
      () => {},
    );
    const bgmWav = await makeStereoMedia(fixture.root, { name: 'bg', seconds: 3, kind: 'wav' });
    const sfxWav = await makeStereoMedia(fixture.root, { name: 'ding', seconds: 1, kind: 'wav' });

    const bgm = (
      await voices.uploadAudioAssets({
        projectId: fixture.project.id,
        type: 'bgm',
        paths: [bgmWav],
      })
    )[0];
    const sfx = (
      await voices.uploadAudioAssets({
        projectId: fixture.project.id,
        type: 'sfx',
        paths: [sfxWav],
      })
    )[0];
    // 未导入版本的 BGM 和音色不应出现在剪辑共享音频列表。
    fixture.assets.create({ projectId: fixture.project.id, type: 'bgm', name: '空配乐' });
    const voice = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'voice',
      name: '角色声线',
    });
    await voices.importVoice({ assetId: voice.id, path: sfxWav, startSeconds: 0, endSeconds: 1 });

    const state = editing.get(fixture.video.id);
    expect(state.sharedAudioAssets.map((item) => [item.type, item.assetId])).toEqual([
      ['bgm', bgm.id],
      ['sfx', sfx.id],
    ]);

    const linkedFirst = await editing.useSharedAudio({
      videoId: fixture.video.id,
      assetId: bgm.id,
    });
    const linkedAgain = await editing.useSharedAudio({
      videoId: fixture.video.id,
      assetId: bgm.id,
    });
    expect(linkedAgain.id).toBe(linkedFirst.id);
    expect(linkedFirst.fileId).toBe(state.sharedAudioAssets[0].fileId);
    expect(linkedFirst.audioCategory).toBe('bgm');

    const sharedFilePath = fixture.assets.media.resolve(linkedFirst.fileId);
    expect(existsSync(sharedFilePath)).toBe(true);
  }));

test(
  'MCP 资产与剪辑工具支持创建、导入、采用 BGM/音效并在剪辑中直接引用铺轨',
  () =>
    withContinuousFixture(async (fixture) => {
      await adoptFirstSegment(fixture);
      const voices = new VoiceAssetService(fixture.db, fixture.assets);
      const drafts = new AssetDraftService(fixture.db);
      const editing = new EditingService(
        fixture.db,
        fixture.projects,
        fixture.assets.media,
        () => {},
      );
      const agentAssets = new AgentAssetService(
        fixture.db,
        fixture.projects,
        fixture.assets,
        drafts,
        () => {},
        voices,
      );
      const agentEditing = new AgentEditingService(fixture.db, fixture.projects, editing);

      const bgmFile = await makeStereoMedia(fixture.root, {
        name: 'bgm-main',
        seconds: 4,
        kind: 'm4a',
      });
      const sfxFile = await makeStereoMedia(fixture.root, {
        name: 'whoosh',
        seconds: 1,
        kind: 'wav',
      });

      expect(() =>
        agentAssets.createAsset({
          projectId: fixture.project.id,
          type: 'bgm',
          name: '错误配乐',
          prompt: '不应允许生图提示词',
        }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET_TYPE' }));

      const createdBgm = agentAssets.createAsset({
        projectId: fixture.project.id,
        type: 'bgm',
        name: '主旋律',
        summary: '温暖轻松的吉他配乐',
      });
      const createdSfx = agentAssets.createAsset({
        projectId: fixture.project.id,
        type: 'sfx',
        name: '转场呼啸',
        summary: '短促转场声',
      });

      const bgmV1 = await agentAssets.importAssetAudio({
        assetId: createdBgm.assetId,
        path: bgmFile,
      });
      expect(bgmV1.adopted).toBe(true);
      expect(bgmV1.durationSeconds).toBeGreaterThan(3.5);

      const bgmV2 = await agentAssets.importAssetAudio({
        assetId: createdBgm.assetId,
        path: bgmFile,
        startSeconds: 0.5,
        endSeconds: 2.5,
      });
      expect(bgmV2.adopted).toBe(false);
      expect(bgmV2.sourceRange).toEqual({ startSeconds: 0.5, endSeconds: 2.5 });

      const adoptedV2 = agentAssets.adoptAssetVersion({
        assetId: createdBgm.assetId,
        versionId: bgmV2.versionId,
      });
      expect(adoptedV2.adoptedVersionId).toBe(bgmV2.versionId);

      await agentAssets.importAssetAudio({
        assetId: createdSfx.assetId,
        path: sfxFile,
      });

      const listedBgms = agentAssets.listAssets({
        projectId: fixture.project.id,
        type: 'bgm',
      });
      expect(listedBgms.assets).toEqual([
        expect.objectContaining({
          id: createdBgm.assetId,
          type: 'bgm',
          name: '主旋律',
          summary: '温暖轻松的吉他配乐',
          adoptedVersionId: bgmV2.versionId,
        }),
      ]);

      const detail = agentAssets.getAsset({ assetId: createdBgm.assetId });
      expect(detail.draft).toBeUndefined();
      expect(detail.previewFiles).toEqual([]);
      expect(detail.versions).toHaveLength(2);

      const timelineBefore = agentEditing.getTimeline({ videoId: fixture.video.id });
      if (!('sharedAudioAssets' in timelineBefore)) throw new Error('剪辑未就绪');
      expect(timelineBefore.sharedAudioAssets).toEqual([
        expect.objectContaining({ assetId: createdBgm.assetId, type: 'bgm', name: '主旋律' }),
        expect.objectContaining({ assetId: createdSfx.assetId, type: 'sfx', name: '转场呼啸' }),
      ]);

      const placedMusic = await agentEditing.importMedia({
        videoId: fixture.video.id,
        sharedAssetId: createdBgm.assetId,
        placeAsMusic: true,
        volume: 0.4,
      });
      expect(placedMusic.source).toMatchObject({
        sharedAssetId: createdBgm.assetId,
        audioCategory: 'bgm',
      });
      expect(placedMusic.music).toMatchObject({ start: 0, volume: 0.4 });

      const placedSfx1 = await agentEditing.importMedia({
        videoId: fixture.video.id,
        sharedAssetId: createdSfx.assetId,
        placeAsSfx: true,
        startSeconds: 0.2,
        volume: 0.8,
      });
      const placedSfx2 = await agentEditing.importMedia({
        videoId: fixture.video.id,
        sharedAssetId: createdSfx.assetId,
        placeAsSfx: true,
        startSeconds: 0.6,
      });
      expect(placedSfx1.sfx).toMatchObject({ start: 0.2, volume: 0.8 });
      expect(placedSfx2.sfx).toMatchObject({ start: 0.6, volume: 1 });
      await expect(
        agentEditing.importMedia({
          videoId: fixture.video.id,
          sharedAssetId: createdSfx.assetId,
          placeAsSfx: true,
          startSeconds: 2.0,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_RANGE' });

      const timelineAfter = agentEditing.getTimeline({ videoId: fixture.video.id });
      if (!('tracks' in timelineAfter)) throw new Error('剪辑未就绪');
      const sfxTrack = timelineAfter.tracks.find((track) => track.track === 'sfx');
      expect(sfxTrack?.clips).toHaveLength(2);
      expect(sfxTrack?.clips[0]).toMatchObject({
        sharedAssetId: createdSfx.assetId,
        audioCategory: 'sfx',
      });
    }),
  60000,
);
