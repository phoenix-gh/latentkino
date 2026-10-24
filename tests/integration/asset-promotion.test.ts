import { test, expect } from 'vitest';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { isEpisodeAsset } from '../../src/shared/asset-scope';
import { applyExtractedAssets } from '../../src/features/assets/extraction';
import { AuthoringService } from '../../src/features/authoring/service';
import { StoryboardService } from '../../src/features/storyboard/service';
import { SettingsService } from '../../src/features/settings/service';
import type { Asset } from '../../src/shared/domain';

test('promotion keeps identity, lineage, adopted image and episode references across subsequent edits', async () =>
  withContinuousFixture(async (f) => {
    const video = f.projects.createVideo({ projectId: f.project.id, title: 'Origin' });
    let asset = f.assets.create({
      projectId: f.project.id,
      videoId: video.id,
      type: 'character',
      name: 'Girl',
      description: 'Original',
      prompt: 'Portrait',
    });
    const job = f.db.put(
      'job',
      'promotion-job',
      {
        assetId: asset.id,
        videoId: video.id,
        projectId: f.project.id,
        status: 'succeeded',
        snapshot: { prompt: 'Portrait' },
      },
      0,
      video.id,
    ).data;
    const version = await f.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
      job.id,
    );
    asset = f.assets.save({ ...asset, adoptedVersionId: version.id });
    const settings = new SettingsService(f.db, f.assets.media.root, {
        get: () => '',
        set: () => {},
      }),
      author = new AuthoringService(f.db, f.projects, settings, {} as any),
      board = new StoryboardService(f.db, f.projects, f.assets, settings, {} as any, {} as any);
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [{ title: 'Shot', description: 'Girl waits', seconds: 3, assetNames: ['Girl'] }],
    });
    const before = board.get({ videoId: video.id }).shots;
    expect(before[0].referenceVersionIds).toEqual([version.id]);
    const counts = ['asset', 'asset_version', 'job'].map((kind) => f.db.list(kind).length);
    const promoted = f.assets.share({ assetId: asset.id, expectedRevision: asset.revision });
    expect(promoted).toMatchObject({
      id: asset.id,
      originVideoId: video.id,
      adoptedVersionId: version.id,
      createdAt: asset.createdAt,
    });
    expect(promoted.videoId).toBeUndefined();
    expect(isEpisodeAsset(promoted, video.id)).toBe(true);
    expect(f.assets.share({ assetId: asset.id, expectedRevision: asset.revision })).toEqual(
      promoted,
    );
    expect(['asset', 'asset_version', 'job'].map((kind) => f.db.list(kind).length)).toEqual(counts);
    expect(f.db.require('asset_version', version.id)).toEqual(version);
    expect(f.db.require('job', job.id)).toEqual(job);
    expect(board.get({ videoId: video.id }).shots).toEqual(before);
    expect(f.assets.list(f.project.id).assets).toContainEqual(promoted);
    expect(f.projects.workspace(video.id).assets).toContainEqual(promoted);
    const other = f.projects.createVideo({ projectId: f.project.id, title: 'Other' });
    expect(f.projects.workspace(other.id).assets).toContainEqual(promoted);
    expect(isEpisodeAsset(promoted, other.id)).toBe(false);
    const reused = f.assets.create({
      ...promoted,
      videoId: other.id,
      sourceAssetVersionId: version.id,
      adoptedVersionId: version.id,
    });
    expect(reused.id).not.toBe(asset.id);
    expect(reused.originVideoId).toBeUndefined();
    let current = promoted;
    for (const action of ['skip', 'overwrite', 'new_version'] as const) {
      const generated: string[] = [];
      const count = f.db.list('asset').length;
      applyExtractedAssets(
        f.db,
        video,
        [{ name: 'Girl', type: 'character', description: 'Updated', prompt: 'Updated portrait' }],
        [{ rowIndex: 0, assetId: current.id, expectedRevision: current.revision, action }],
        (id) => generated.push(id),
      );
      current = f.db.require<Asset>('asset', asset.id);
      expect(f.db.list('asset')).toHaveLength(count);
      expect(current.adoptedVersionId).toBe(version.id);
      expect(current.description).toBe(action === 'skip' ? 'Original' : 'Updated');
      expect(generated).toEqual(action === 'new_version' ? [asset.id] : []);
    }
    expect(() => f.assets.save({ ...current, originVideoId: other.id })).toThrow();
    author.save({
      videoId: video.id,
      stage: 'storyboard',
      content: [{ title: 'New shot', description: 'Girl walks', seconds: 3, assetNames: ['Girl'] }],
    });
    expect(board.get({ videoId: video.id }).shots[0].referenceVersionIds).toEqual([version.id]);
  }));

test('promotion rejects stale revisions and private inherited images without changing records', async () =>
  withContinuousFixture(async (f) => {
    const source = f.assets.create({
      projectId: f.project.id,
      videoId: f.video.id,
      type: 'scene',
      name: 'Forest',
      description: '',
      prompt: '',
    });
    const version = await f.assets.addVersion(
      source.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const alias = f.assets.create({
      ...source,
      name: 'Alias',
      sourceAssetVersionId: version.id,
      adoptedVersionId: version.id,
    });
    expect(() => f.assets.share({ assetId: alias.id, expectedRevision: alias.revision })).toThrow(
      expect.objectContaining({ code: 'INVALID_SOURCE' }),
    );
    expect(f.db.require('asset', alias.id)).toEqual(alias);
    const changed = f.assets.save({ ...source, prompt: 'New prompt' });
    expect(() => f.assets.share({ assetId: source.id, expectedRevision: source.revision })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    f.assets.share({ assetId: source.id, expectedRevision: changed.revision });
    const promoted = f.assets.share({ assetId: alias.id, expectedRevision: alias.revision });
    expect(promoted.sourceAssetVersionId).toBe(version.id);
    expect(promoted.adoptedVersionId).toBe(version.id);
    expect(f.assets.list(f.project.id).versions).toContainEqual(version);
    f.assets.remove({ assetId: promoted.id, revision: promoted.revision });
    expect(() =>
      f.assets.share({ assetId: promoted.id, expectedRevision: promoted.revision }),
    ).toThrow();
    const frame = f.assets.create({ ...source, type: 'frame' });
    expect(() => f.assets.share({ assetId: frame.id, expectedRevision: frame.revision })).toThrow();
  }));
