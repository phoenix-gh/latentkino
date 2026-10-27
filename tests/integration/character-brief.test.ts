import { test, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { extractedAssetsSchema, applyExtractedAssets } from '../../src/features/assets/extraction';
import { changeAssetType } from '../../src/shared/asset-content';
import type { Asset, StageRevision } from '../../src/shared/domain';

test('legacy character storage and asset stages migrate once without touching identity or historical jobs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-brief-migration-'));
  const path = join(directory, 'studio.sqlite');
  try {
    openDatabase(path).close();
    const sql = new DatabaseSync(path);
    sql.exec('DELETE FROM migrations WHERE version=2');
    const character = {
      id: 'character',
      type: 'character',
      name: 'Girl',
      description: '旧角色描述',
      revision: 7,
      projectId: 'project',
      createdAt: '2020-01-01',
      updatedAt: '2021-01-01',
      adoptedVersionId: 'image-version',
      sourceAssetVersionId: 'source-version',
      prompt: 'Portrait',
    };
    const scene = { ...character, id: 'scene', type: 'scene', description: '旧场景描述' };
    const existingBrief = { ...character, id: 'brief', brief: '', description: '不应恢复此旧值' };
    const stage = { id: 'stage', stage: 'assets', content: [character, scene], revision: 3 };
    const job = { id: 'job', snapshot: { asset: character }, revision: 1 };
    const insert = sql.prepare(
      'INSERT INTO records(id,kind,parent_id,revision,data,created_at,updated_at) VALUES(?,?,NULL,?,?,?,?)',
    );
    for (const [kind, record] of [
      ['asset', character],
      ['asset', scene],
      ['asset', existingBrief],
      ['stage', stage],
      ['job', job],
    ] as const) {
      insert.run(
        record.id,
        kind,
        record.revision,
        JSON.stringify(record),
        '2020-01-01',
        '2021-01-01',
      );
    }
    sql.close();
    for (let iteration = 0; iteration < 2; iteration++) {
      const database = openDatabase(path);
      try {
        const migrated = database.require<Asset>('asset', character.id);
        expect(migrated).toMatchObject({
          id: character.id,
          brief: '旧角色描述',
          revision: 7,
          adoptedVersionId: 'image-version',
          sourceAssetVersionId: 'source-version',
          createdAt: character.createdAt,
          updatedAt: character.updatedAt,
        });
        expect(migrated).not.toHaveProperty('description');
        expect(database.require<Asset>('asset', 'brief').brief).toBe('');
        expect(database.require('asset', 'scene')).toEqual(scene);
        expect((database.require<StageRevision>('stage', 'stage').content as Asset[])[0]).toEqual(
          migrated,
        );
        expect(database.require('job', 'job')).toEqual(job);
      } finally {
        database.close();
      }
    }
    const stored = new DatabaseSync(path);
    try {
      expect(
        JSON.parse(
          String(stored.prepare("SELECT data FROM records WHERE id='character'").get()!.data),
        ),
      ).not.toHaveProperty('description');
    } finally {
      stored.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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
