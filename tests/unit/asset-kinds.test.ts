import { expect, test } from 'vitest';
import {
  ASSET_TYPE_LABELS,
  isAudioAsset,
  isAudioMediaAsset,
  isDesignAsset,
  isDesignAssetType,
  isLibraryAsset,
  isLibraryImageType,
  isSharedOnlyAssetType,
  isVoiceAsset,
} from '../../src/shared/asset-content';

test('角色、场景、道具属于设计素材，镜头画面和音频素材不属于', () => {
  expect(isDesignAsset({ type: 'character' })).toBe(true);
  expect(isDesignAsset({ type: 'scene' })).toBe(true);
  expect(isDesignAsset({ type: 'prop' })).toBe(true);
  expect(isDesignAsset({ type: 'frame' })).toBe(false);
  expect(isDesignAsset({ type: 'voice' })).toBe(false);
  expect(isDesignAsset({ type: 'bgm' })).toBe(false);
  expect(isDesignAsset({ type: 'sfx' })).toBe(false);
  expect(isDesignAssetType('voice')).toBe(false);
  expect(isDesignAssetType('bgm')).toBe(false);
  expect(isDesignAssetType('sfx')).toBe(false);
});

test('只有音色素材是音色，BGM 与音效属于共享音频素材但不混入音色或图片', () => {
  expect(isVoiceAsset({ type: 'voice' })).toBe(true);
  expect(isVoiceAsset({ type: 'bgm' })).toBe(false);
  expect(isVoiceAsset({ type: 'sfx' })).toBe(false);
  expect(isVoiceAsset({ type: 'character' })).toBe(false);
  expect(isVoiceAsset({ type: 'frame' })).toBe(false);

  expect(isAudioMediaAsset({ type: 'bgm' })).toBe(true);
  expect(isAudioMediaAsset({ type: 'sfx' })).toBe(true);
  expect(isAudioMediaAsset({ type: 'voice' })).toBe(false);

  expect(isAudioAsset({ type: 'voice' })).toBe(true);
  expect(isAudioAsset({ type: 'bgm' })).toBe(true);
  expect(isAudioAsset({ type: 'sfx' })).toBe(true);
  expect(isAudioAsset({ type: 'other' })).toBe(false);

  expect(isLibraryAsset({ type: 'bgm' })).toBe(true);
  expect(isLibraryAsset({ type: 'sfx' })).toBe(true);
  expect(isLibraryImageType('bgm')).toBe(false);
  expect(isLibraryImageType('sfx')).toBe(false);

  expect(isSharedOnlyAssetType('other')).toBe(true);
  expect(isSharedOnlyAssetType('bgm')).toBe(true);
  expect(isSharedOnlyAssetType('sfx')).toBe(true);
  expect(isSharedOnlyAssetType('voice')).toBe(false);

  expect(ASSET_TYPE_LABELS.bgm).toBe('BGM');
  expect(ASSET_TYPE_LABELS.sfx).toBe('音效');
});
