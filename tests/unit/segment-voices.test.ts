import { expect, test } from 'vitest';
import {
  MAX_REFERENCE_AUDIOS,
  resolveSegmentVoices,
  voiceSignature,
  promptVoicesChanged,
  voiceOverridesFromSnapshot,
} from '../../src/shared/segment-voices';
import type { Asset, AssetRef, AssetVersion } from '../../src/shared/domain';

const BASE = { projectId: 'p', revision: 1, createdAt: '', updatedAt: '', prompt: '' };

function asset(id: string, type: Asset['type'], extra: Partial<Asset> = {}): Asset {
  return { ...BASE, id, type, name: id, ...extra } as Asset;
}

function version(id: string, assetId: string): AssetVersion {
  return { ...BASE, id, assetId, fileId: `file-${id}` } as AssetVersion;
}

function ref(assetVersionId: string, slot: number, role = 'character'): AssetRef {
  return { assetVersionId, role, slot };
}

/** 三个角色各有默认音色，另有一个场景和一个备用音色。 */
function library() {
  const assets = [
    asset('alice', 'character', { defaultVoiceAssetId: 'voice-a' }),
    asset('bob', 'character', { defaultVoiceAssetId: 'voice-b' }),
    asset('carol', 'character', { defaultVoiceAssetId: 'voice-c' }),
    asset('dave', 'character', { defaultVoiceAssetId: 'voice-d' }),
    asset('kitchen', 'scene'),
    asset('voice-a', 'voice', { adoptedVersionId: 'va1' }),
    asset('voice-b', 'voice', { adoptedVersionId: 'vb1' }),
    asset('voice-c', 'voice', { adoptedVersionId: 'vc1' }),
    asset('voice-d', 'voice', { adoptedVersionId: 'vd1' }),
    asset('voice-spare', 'voice', { adoptedVersionId: 'vs1' }),
  ];
  const versions = [
    version('alice-1', 'alice'),
    version('alice-2', 'alice'),
    version('bob-1', 'bob'),
    version('carol-1', 'carol'),
    version('dave-1', 'dave'),
    version('kitchen-1', 'kitchen'),
    version('va1', 'voice-a'),
    version('vb1', 'voice-b'),
    version('vc1', 'voice-c'),
    version('vd1', 'voice-d'),
    version('vs1', 'voice-spare'),
  ];
  return { assets, versions };
}

test('H3 Reference 节点最多接收 3 段参考音频', () => {
  expect(MAX_REFERENCE_AUDIOS).toBe(3);
});

test('默认带入角色音色', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0)],
    ...library(),
  });

  expect(result.voices).toEqual([
    {
      speakerAssetId: 'alice',
      voiceAssetId: 'voice-a',
      voiceVersionId: 'va1',
      speaker: 'S1',
      audioNumber: 1,
      source: 'character-default',
    },
  ]);
  expect(result.warnings).toEqual([]);
});

test('覆盖为其他音色', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0)],
    voiceOverrides: { alice: 'voice-spare' },
    ...library(),
  });

  expect(result.voices[0]).toMatchObject({
    voiceAssetId: 'voice-spare',
    voiceVersionId: 'vs1',
    source: 'segment-override',
  });
});

test('覆盖为 none 不带入', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0), ref('bob-1', 1)],
    voiceOverrides: { alice: 'none' },
    ...library(),
  });

  expect(result.voices.map((voice) => [voice.speakerAssetId, voice.speaker])).toEqual([
    ['bob', 'S1'],
  ]);
});

test('非 Reference 模式只警示', () => {
  const result = resolveSegmentVoices({
    mode: 'I2VA',
    references: [ref('alice-1', 0, 'first_frame')],
    ...library(),
  });

  expect(result.voices).toEqual([]);
  expect(result.warnings).toEqual([{ kind: 'mode-unsupported', speakerAssetIds: ['alice'] }]);
});

test('同一角色多张图片只带入一次', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0), ref('alice-2', 1), ref('bob-1', 2)],
    ...library(),
  });

  expect(result.voices.map((voice) => voice.speakerAssetId)).toEqual(['alice', 'bob']);
});

test('场景和道具不带入', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('kitchen-1', 0, 'scene')],
    ...library(),
  });

  expect(result).toEqual({ voices: [], warnings: [] });
});

test('音色已删除或没有采用版本时跳过并警示', () => {
  const { assets, versions } = library();
  const edited = assets.map((item) =>
    item.id === 'voice-a'
      ? { ...item, deletedAt: '2026-11-09' }
      : item.id === 'voice-b'
        ? { ...item, adoptedVersionId: undefined }
        : item,
  );

  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0), ref('bob-1', 1)],
    assets: edited,
    versions,
  });

  expect(result.voices).toEqual([]);
  expect(result.warnings).toEqual([
    { kind: 'voice-deleted', speakerAssetId: 'alice' },
    { kind: 'voice-not-adopted', speakerAssetId: 'bob' },
  ]);
});

test('超出上限按出场顺序截断', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('dave-1', 0), ref('alice-1', 1), ref('bob-1', 2), ref('carol-1', 3)],
    ...library(),
  });

  expect(result.voices.map((voice) => voice.speakerAssetId)).toEqual(['dave', 'alice', 'bob']);
  expect(result.warnings).toEqual([{ kind: 'over-limit', droppedSpeakerAssetIds: ['carol'] }]);
});

test('S 编号与 Audio 编号按引用数组顺序连续，与图片编号和上传顺序一致', () => {
  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 2), ref('kitchen-1', 0, 'scene'), ref('bob-1', 1)],
    ...library(),
  });

  expect(
    result.voices.map((voice) => [voice.speakerAssetId, voice.speaker, voice.audioNumber]),
  ).toEqual([
    ['alice', 'S1', 1],
    ['bob', 'S2', 2],
  ]);
});

test('音色签名随角色与采用版本变化', () => {
  const first = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0)],
    ...library(),
  });
  const replaced = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('alice-1', 0)],
    voiceOverrides: { alice: 'voice-spare' },
    ...library(),
  });

  expect(voiceSignature(first.voices)).toBe('alice:va1');
  expect(voiceSignature(replaced.voices)).not.toBe(voiceSignature(first.voices));
  expect(voiceSignature([])).toBe('');
});

test('适配后音色变化才提示重新适配，未写提示词或旧提示词无音色时不提示', () => {
  const segment = {
    generationMode: 'Reference' as const,
    references: [ref('alice-1', 0)],
    prompts: { zh: '已写', en: '', submitLanguage: 'zh' as const, syncState: 'synced' as const },
  };

  expect(
    promptVoicesChanged({
      segment: { ...segment, promptsVoiceSignature: 'alice:va1' },
      acceptsAudio: true,
      ...library(),
    }),
  ).toBe(false);
  expect(
    promptVoicesChanged({
      segment: {
        ...segment,
        promptsVoiceSignature: 'alice:va1',
        voiceOverrides: { alice: 'none' },
      },
      acceptsAudio: true,
      ...library(),
    }),
  ).toBe(true);
  expect(
    promptVoicesChanged({
      segment: { ...segment, prompts: { ...segment.prompts, zh: '' } },
      acceptsAudio: true,
      ...library(),
    }),
  ).toBe(false);
  expect(promptVoicesChanged({ segment, acceptsAudio: false, ...library() })).toBe(false);
});

test('按任务快照反推音色覆盖：快照里的角色改用当时的音色，其余出场角色不带音色', () => {
  const overrides = voiceOverridesFromSnapshot({
    references: [ref('alice-1', 0), ref('bob-1', 1)],
    voices: [
      {
        speakerAssetId: 'alice',
        voiceAssetId: 'voice-spare',
        voiceVersionId: 'vs1',
        speaker: 'S1',
        audioNumber: 1,
        source: 'segment-override',
      },
    ],
    ...library(),
  });

  expect(overrides).toEqual({ alice: 'voice-spare', bob: 'none' });
});

test('段落引用共享角色时，使用本集副本设置的默认音色', () => {
  const { assets, versions } = library();
  const sharedHero = asset('hero', 'character');
  const episodeHero = asset('hero-episode', 'character', {
    videoId: 'video-1',
    sourceAssetVersionId: 'hero-1',
    defaultVoiceAssetId: 'voice-a',
  });

  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('hero-1', 0)],
    assets: [...assets, sharedHero, episodeHero],
    versions: [...versions, version('hero-1', 'hero')],
  });

  expect(result.voices).toEqual([
    expect.objectContaining({ speakerAssetId: 'hero', voiceAssetId: 'voice-a' }),
  ]);
});

test('本集副本自己的图片被引用但副本没设音色时，沿用共享角色的音色', () => {
  const { assets, versions } = library();
  const sharedHero = asset('hero', 'character', { defaultVoiceAssetId: 'voice-b' });
  const episodeHero = asset('hero-episode', 'character', {
    videoId: 'video-1',
    sourceAssetVersionId: 'hero-1',
  });

  const result = resolveSegmentVoices({
    mode: 'Reference',
    references: [ref('hero-episode-1', 0)],
    assets: [...assets, sharedHero, episodeHero],
    versions: [...versions, version('hero-1', 'hero'), version('hero-episode-1', 'hero-episode')],
  });

  expect(result.voices).toEqual([
    expect.objectContaining({ speakerAssetId: 'hero-episode', voiceAssetId: 'voice-b' }),
  ]);
});
