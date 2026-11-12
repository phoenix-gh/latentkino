import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';

test('设置与清除角色默认音色', () =>
  withContinuousFixture(async (f) => {
    const character = f.assets.create({ projectId: f.project.id, type: 'character', name: 'Sam' });
    const voice = f.assets.create({ projectId: f.project.id, type: 'voice', name: 'Sam 的声音' });

    const linked = f.assets.setDefaultVoice({
      assetId: character.id,
      expectedRevision: character.revision,
      voiceAssetId: voice.id,
    });
    const cleared = f.assets.setDefaultVoice({
      assetId: character.id,
      expectedRevision: linked.revision,
    });

    expect(linked.defaultVoiceAssetId).toBe(voice.id);
    expect(cleared.defaultVoiceAssetId).toBeUndefined();
  }));

test('只有角色可设置默认音色，且必须指向未删除的音色', () =>
  withContinuousFixture(async (f) => {
    const scene = f.assets.create({ projectId: f.project.id, type: 'scene', name: '厨房' });
    const character = f.assets.create({ projectId: f.project.id, type: 'character', name: 'Sam' });
    const otherCharacter = f.assets.create({
      projectId: f.project.id,
      type: 'character',
      name: 'Ann',
    });
    const voice = f.assets.create({ projectId: f.project.id, type: 'voice', name: '声音' });
    const removed = f.assets.remove({ assetId: voice.id, revision: voice.revision });

    expect(() =>
      f.assets.setDefaultVoice({
        assetId: scene.id,
        expectedRevision: scene.revision,
        voiceAssetId: voice.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_ASSET_TYPE' }));
    expect(() =>
      f.assets.setDefaultVoice({
        assetId: character.id,
        expectedRevision: character.revision,
        voiceAssetId: otherCharacter.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VOICE' }));
    expect(() =>
      f.assets.setDefaultVoice({
        assetId: character.id,
        expectedRevision: character.revision,
        voiceAssetId: removed.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VOICE' }));
  }));

test('共享角色不能引用本集音色，本集角色可以引用共享音色', () =>
  withContinuousFixture(async (f) => {
    const sharedCharacter = f.assets.create({
      projectId: f.project.id,
      type: 'character',
      name: '共享角色',
    });
    const episodeCharacter = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'character',
      name: '本集角色',
    });
    const sharedVoice = f.assets.create({ projectId: f.project.id, type: 'voice', name: '共享' });
    const episodeVoice = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'voice',
      name: '本集',
    });

    expect(() =>
      f.assets.setDefaultVoice({
        assetId: sharedCharacter.id,
        expectedRevision: sharedCharacter.revision,
        voiceAssetId: episodeVoice.id,
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_VOICE' }));
    expect(
      f.assets.setDefaultVoice({
        assetId: episodeCharacter.id,
        expectedRevision: episodeCharacter.revision,
        voiceAssetId: sharedVoice.id,
      }).defaultVoiceAssetId,
    ).toBe(sharedVoice.id);
  }));

test('保存段落时保留音色覆盖，且不把段落标记为内容已改', () =>
  withContinuousFixture(async (f) => {
    const segment = f.projects.workspace(f.video.id).segments[0];

    const saved = f.projects.saveSegment({ ...segment, voiceOverrides: { someone: 'none' } });
    const cleared = f.projects.saveSegment({ ...saved, voiceOverrides: undefined });

    expect(saved.voiceOverrides).toEqual({ someone: 'none' });
    expect(saved.continuityState).toBe(segment.continuityState);
    expect(cleared.voiceOverrides).toBeUndefined();
  }));
