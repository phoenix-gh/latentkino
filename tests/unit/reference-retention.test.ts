/**
 * 参考图的参考方式（H3 retention_analysis）：完整保留、部分保留、弱参考，各带一句保留说明。
 * 系统按素材类型定义符合实际的默认参考方式与范围：
 * - 角色 / 道具：默认完整保留（不照搬参考图背景、站姿或固定视角）；
 * - 场景：默认部分保留（保留环境布局、陈设与材质，机位与光影随镜头变化）；
 * - 其他：默认弱参考（只参考风格、色调、光影或氛围）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  defaultRetentionLevel,
  defaultRetentionNote,
  normalizeReferenceRetention,
  resolveReferenceRetention,
  supportsDefaultReferenceRetention,
} from '../../src/shared/reference-retention';
import { writeH3FixedPrompt, type H3FixedInput } from '../../src/features/prompts/h3-fixed-adapter';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';

test('各素材类型有符合实际的系统默认参考方式与范围，不统一默认成全参考', () => {
  expect(defaultRetentionLevel('character')).toBe('fully_preserved');
  expect(defaultRetentionLevel('prop')).toBe('fully_preserved');
  expect(defaultRetentionLevel('scene')).toBe('partially_preserved');
  expect(defaultRetentionLevel('other')).toBe('weak_reference');

  const scene = resolveReferenceRetention(undefined, 'scene');
  expect(scene.level).toBe('partially_preserved');
  expect(scene.note).toContain('机位、构图、景别、光影和天气按各镜头描述变化');

  const character = resolveReferenceRetention(undefined, 'character');
  expect(character.level).toBe('fully_preserved');
  expect(character.note).toContain('不照搬参考图的站姿和背景');

  const prop = resolveReferenceRetention(undefined, 'prop');
  expect(prop.level).toBe('fully_preserved');
  expect(prop.note).toContain('不照搬参考图背景');

  const other = resolveReferenceRetention(undefined, 'other');
  expect(other.level).toBe('weak_reference');
  expect(other.note).toContain('只参考画面的风格、色调、光影或氛围特征');
});

test('弱参考、部分保留和完整保留有各自的默认说明，填了说明就用填的', () => {
  expect(resolveReferenceRetention({ level: 'weak_reference' }, 'scene').note).toBe(
    '只参考环境的地貌、色调和氛围，不沿用参考图的机位、构图和景别。',
  );
  expect(
    resolveReferenceRetention({ level: 'partially_preserved', note: '  ' }, 'character').note,
  ).toContain('按镜头描述变化');
  expect(
    resolveReferenceRetention({ level: 'weak_reference', note: '只参考雨夜的色调' }, 'scene'),
  ).toEqual({ level: 'weak_reference', note: '只参考雨夜的色调' });
});

test('规范化参考方式按各自素材类型的系统默认判断是否省略保存', () => {
  // 场景系统默认是部分保留：设回部分保留+默认说明时清除自定义；显式设为完整保留时必须保留覆盖。
  expect(normalizeReferenceRetention({ level: 'partially_preserved', note: ' ' }, 'scene')).toBe(
    undefined,
  );
  expect(normalizeReferenceRetention({ level: 'fully_preserved' }, 'scene')).toEqual({
    level: 'fully_preserved',
  });
  // 其他素材系统默认是弱参考。
  expect(normalizeReferenceRetention({ level: 'weak_reference' }, 'other')).toBe(undefined);
  expect(normalizeReferenceRetention({ level: 'partially_preserved' }, 'other')).toEqual({
    level: 'partially_preserved',
  });
});

test('H3 固定转换按参考方式写 retention_analysis', () => {
  const input: H3FixedInput = {
    mode: 'Reference',
    seconds: 4,
    summary: '小刺跑过草地',
    beats: [{ start: 0, text: '@[小刺](v-hero)跑过@[草地](v-field)' }],
    ambience: '',
    visualStyle: '',
    references: [
      {
        number: 1,
        assetVersionId: 'v-hero',
        inputRole: 'character',
        name: '小刺',
        summary: '小刺猬',
        retention: { level: 'partially_preserved', note: '保留体型和配色，换上雨衣。' },
      },
      {
        number: 2,
        assetVersionId: 'v-field',
        inputRole: 'scene',
        name: '草地',
        summary: '开阔的草地',
        retention: { level: 'weak_reference', note: '只参考草地的色调和氛围。' },
      },
    ],
  };
  const prompt = writeH3FixedPrompt(input);
  expect(prompt).toContain(
    '<Subject 1> (appears in [Shot 1]): partially_preserved - 保留体型和配色，换上雨衣。',
  );
  expect(prompt).toContain(
    '<Subject 2> (appears in [Shot 1]): weak_reference - 只参考草地的色调和氛围。',
  );
});

test('未单独设置时沿用素材默认参考方式和描述，分镜设置可覆盖素材默认', () => {
  const assetDefault = {
    level: 'partially_preserved' as const,
    note: '保留五官与发型，服装按镜头切换。',
  };
  expect(resolveReferenceRetention(undefined, 'character', assetDefault)).toEqual(assetDefault);
  expect(
    resolveReferenceRetention({ level: 'fully_preserved' }, 'character', assetDefault),
  ).toEqual({
    level: 'fully_preserved',
    note: defaultRetentionNote('fully_preserved', 'character'),
  });
  expect(
    resolveReferenceRetention({ level: 'partially_preserved' }, 'character', assetDefault),
  ).toEqual(assetDefault);
  expect(
    resolveReferenceRetention(
      { level: 'weak_reference', note: '本镜只借光影' },
      'character',
      assetDefault,
    ),
  ).toEqual({
    level: 'weak_reference',
    note: '本镜只借光影',
  });
});

test('AssetService 支持为图片素材设置默认参考方式并拒绝音色等不支持的类型', () => {
  expect(supportsDefaultReferenceRetention('character')).toBe(true);
  expect(supportsDefaultReferenceRetention('scene')).toBe(true);
  expect(supportsDefaultReferenceRetention('prop')).toBe(true);
  expect(supportsDefaultReferenceRetention('other')).toBe(true);
  expect(supportsDefaultReferenceRetention('voice')).toBe(false);
  expect(normalizeReferenceRetention({ level: 'fully_preserved', note: '   ' }, 'prop')).toBe(
    undefined,
  );

  const dir = mkdtempSync(join(tmpdir(), 'mk-asset-retention-'));
  const db = openDatabase(join(dir, 'studio.sqlite'));
  try {
    const service = new AssetService(db, join(dir, 'media'));
    db.put('project', 'p1', { name: 'P1', defaultSpec: { width: 1280, height: 720, fps: 24 } });
    const scene = db.put(
      'asset',
      'a-scene',
      {
        projectId: 'p1',
        type: 'scene',
        name: '咖啡馆',
        prompt: '',
      },
      0,
      'p1',
    ).data;
    const saved = service.setDefaultReferenceRetention({
      assetId: scene.id,
      expectedRevision: scene.revision,
      retention: { level: 'fully_preserved', note: '固定保持咖啡馆正门机位与暖色灯光。' },
    });
    expect(saved.defaultReferenceRetention).toEqual({
      level: 'fully_preserved',
      note: '固定保持咖啡馆正门机位与暖色灯光。',
    });

    // 场景恢复为系统默认（部分保留）后清除冗余自定义记录。
    const cleared = service.setDefaultReferenceRetention({
      assetId: saved.id,
      expectedRevision: saved.revision,
      retention: { level: 'partially_preserved' },
    });
    expect(cleared.defaultReferenceRetention).toBeUndefined();

    const voice = db.put(
      'asset',
      'a-voice',
      {
        projectId: 'p1',
        type: 'voice',
        name: '旁白',
        prompt: '',
      },
      0,
      'p1',
    ).data;
    expect(() =>
      service.setDefaultReferenceRetention({
        assetId: voice.id,
        expectedRevision: voice.revision,
        retention: { level: 'weak_reference' },
      }),
    ).toThrow(/图片素材/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
