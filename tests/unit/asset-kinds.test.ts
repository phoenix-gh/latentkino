import { expect, test } from 'vitest';
import { isDesignAsset, isDesignAssetType, isVoiceAsset } from '../../src/shared/asset-content';

test('角色、场景、道具属于设计素材，镜头画面和音色不属于', () => {
  expect(isDesignAsset({ type: 'character' })).toBe(true);
  expect(isDesignAsset({ type: 'scene' })).toBe(true);
  expect(isDesignAsset({ type: 'prop' })).toBe(true);
  expect(isDesignAsset({ type: 'frame' })).toBe(false);
  expect(isDesignAsset({ type: 'voice' })).toBe(false);
  expect(isDesignAssetType('voice')).toBe(false);
});

test('只有音色素材是音色', () => {
  expect(isVoiceAsset({ type: 'voice' })).toBe(true);
  expect(isVoiceAsset({ type: 'character' })).toBe(false);
  expect(isVoiceAsset({ type: 'frame' })).toBe(false);
});
