import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import { promptAssetSummary } from '../../src/features/prompts/context';

test('角色特点直接保存到正式素材，不经过草稿和采纳，只有角色可以填写', () =>
  withContinuousFixture(async (f) => {
    const character = f.assets.create({
      projectId: f.project.id,
      type: 'character',
      name: 'Sam',
      description: '戴圆框眼镜的爸爸',
      prompt: '',
    });
    const drafts = new AssetDraftService(f.db);
    const draftBefore = drafts.get({ assetId: character.id });

    const saved = f.assets.updateTraits({
      assetId: character.id,
      expectedRevision: character.revision,
      traits: '声音：温和的成年男声，语速慢',
    });

    expect(saved.traits).toBe('声音：温和的成年男声，语速慢');
    expect(f.db.require('asset', character.id)).toMatchObject({ traits: saved.traits });
    expect(drafts.get({ assetId: character.id }).revision).toBe(draftBefore.revision);
    expect(() =>
      f.assets.updateTraits({
        assetId: character.id,
        expectedRevision: character.revision,
        traits: '过期的修改',
      }),
    ).toThrow(/已更新/);
    const scene = f.assets.create({
      projectId: f.project.id,
      type: 'scene',
      name: '厨房',
      description: '',
      prompt: '',
    });
    expect(() =>
      f.assets.updateTraits({ assetId: scene.id, expectedRevision: scene.revision, traits: 'x' }),
    ).toThrow(/角色/);
  }));

test('写脚本和分镜时角色同时带简单描述和角色特点', () => {
  const summary = promptAssetSummary({
    id: 'sam',
    projectId: 'p',
    type: 'character',
    name: 'Sam',
    brief: '戴圆框眼镜的爸爸',
    traits: '声音：温和的成年男声',
    prompt: '',
    revision: 0,
    createdAt: '',
    updatedAt: '',
  } as any);
  expect(summary).toMatchObject({ brief: '戴圆框眼镜的爸爸', traits: '声音：温和的成年男声' });
});
