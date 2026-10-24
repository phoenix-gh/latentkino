import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { extractionCandidates } from '../../src/shared/asset-extraction';
import type { Asset } from '../../src/shared/domain';

test('removing assets hides them without breaking pinned versions or same-name re-creation', async () =>
  withContinuousFixture(async (f) => {
    const asset = f.assets.create({
        projectId: f.project.id,
        name: 'Girl',
        type: 'character',
        description: 'Girl',
      }),
      version = await f.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png'));
    const segment = f.projects.workspace(f.video.id).segments[0];
    f.projects.saveSegment({
      ...segment,
      references: [{ assetVersionId: version.id, role: 'character', slot: 0 }],
    });
    f.assets.remove({ assetId: asset.id, revision: asset.revision });
    expect(f.assets.list(f.project.id).assets).toEqual([]);
    expect(existsSync(f.assets.media.resolve(version.fileId))).toBe(true);
    const w = f.projects.workspace(f.video.id);
    expect(w.segments[0].references[0].assetVersionId).toBe(version.id);
    expect(w.assetVersions).toContainEqual(version);
    expect(extractionCandidates({ ...asset, type: 'character' }, w.assets, f.video.id)).toEqual([]);
    expect(() => f.assets.save(asset)).toThrow(expect.objectContaining({ code: 'ASSET_DELETED' }));
    expect(() => f.assets.addFileVersion(asset.id, version.fileId)).toThrow(
      expect.objectContaining({ code: 'ASSET_DELETED' }),
    );
    const replacement = f.assets.create({
      projectId: f.project.id,
      name: 'Girl',
      type: 'character',
      description: 'New',
    });
    expect(f.assets.list(f.project.id).assets).toEqual([replacement]);
  }));

test('deletion checks revision and active workflow/image tasks', async () =>
  withContinuousFixture(async (f) => {
    const asset = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      name: 'Girl',
      type: 'character',
      description: 'Girl',
    });
    expect(() => f.assets.remove({ assetId: asset.id, revision: asset.revision + 1 })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    const job = f.db.put(
      'job',
      'active-job',
      { assetId: asset.id, status: 'running' },
      0,
      asset.id,
    ).data;
    expect(() => f.assets.remove({ assetId: asset.id, revision: asset.revision })).toThrow(
      expect.objectContaining({ code: 'ASSET_BUSY' }),
    );
    f.db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
    const creation = f.db.put(
      'image_creation',
      'active-image',
      { assetId: asset.id, status: 'downloading' },
      0,
      f.project.id,
    ).data;
    expect(() => f.assets.remove({ assetId: asset.id, revision: asset.revision })).toThrow(
      expect.objectContaining({ code: 'ASSET_BUSY' }),
    );
    f.db.put(
      'image_creation',
      creation.id,
      { ...creation, status: 'succeeded' },
      creation.revision,
    );
    expect(f.assets.remove({ assetId: asset.id, revision: asset.revision }).deletedAt).toBeTruthy();
    expect(f.db.require<Asset>('asset', asset.id).videoId).toBe(f.video.id);
  }));
