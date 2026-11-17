import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { extractedAssetsSchema, applyExtractedAssets } from '../../src/features/assets/extraction';
import { changeAssetType } from '../../src/shared/asset-content';
import type { Asset } from '../../src/shared/domain';

test('create, save and extraction retain summary fields and reject changes to existing asset types', async () =>
  withContinuousFixture(async (fixture) => {
    const character = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: 'Girl',
      brief: '新角色简介',
    });
    expect(character.brief).toBe('新角色简介');
    expect(character).not.toHaveProperty('description');
    const saved = fixture.assets.save({ ...character, brief: '保存的简介' });
    expect(saved.brief).toBe('保存的简介');
    expect(saved).not.toHaveProperty('description');
    const rows = extractedAssetsSchema.parse([
      { type: 'character', name: 'Girl', brief: '提取的简介', prompt: 'Portrait' },
      { type: 'scene', name: 'Forest', description: '森林', prompt: 'Forest' },
    ]);
    applyExtractedAssets(fixture.db, fixture.video, rows, [
      { rowIndex: 0, assetId: saved.id, expectedRevision: saved.revision, action: 'overwrite' },
    ]);
    expect(fixture.db.require<Asset>('asset', saved.id).brief).toBe('提取的简介');
    expect(fixture.db.list<Asset>('asset').find((asset) => asset.name === 'Forest')).toMatchObject({
      description: '森林',
    });
    const extractedCharacter = fixture.db.require<Asset>('asset', saved.id);
    expect(() => fixture.assets.save(changeAssetType(extractedCharacter, 'scene'))).toThrow(
      expect.objectContaining({ code: 'ASSET_TYPE_IMMUTABLE' }),
    );
    expect(fixture.db.require<Asset>('asset', saved.id)).toEqual(extractedCharacter);
    const legacy = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Legacy',
      description: '兼容旧输入',
    });
    expect(legacy.brief).toBe('兼容旧输入');
    expect(legacy).not.toHaveProperty('description');
  }));
