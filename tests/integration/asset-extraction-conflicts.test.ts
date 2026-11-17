import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { resolve } from 'node:path';
import type { Asset, Job } from '../../src/shared/domain';
import { extractionCandidates } from '../../src/shared/asset-extraction';

test.each(['skip', 'overwrite', 'new_version'] as const)(
  'same-name %s keeps identity and historical images',
  async (action) =>
    withContinuousFixture(async (f) => {
      const settings = new SettingsService(f.db, f.assets.media.root, {
          get: () => '',
          set: () => {},
        }),
        author = new AuthoringService(f.db, f.projects, settings, {} as any);
      author.save({ videoId: f.video.id, stage: 'script', content: 'A girl' });
      const asset = f.assets.create({
          projectId: f.project.id,
          videoId: f.video.id,
          type: 'character',
          name: 'Girl',
          description: 'Original',
          prompt: 'old prompt',
        }),
        v = await f.assets.addVersion(asset.id, resolve('tests/fixtures/visuals/forest.png')),
        old = f.assets.save({ ...asset, adoptedVersionId: v.id });
      const service = settings.saveComfyService({
          name: 'Mock',
          baseUrl: 'http://localhost:9999',
          headers: [],
          enabled: true,
        }),
        wf = new WorkflowService(f.db).save({
          name: 'Images',
          serviceId: service.id,
          outputType: 'image',
          template: { '1': { class_type: 'SaveImage', inputs: { text: '' } } },
          mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
          outputNodes: ['1'],
          maxReferences: 0,
        });
      f.projects.save({ ...f.project, imageWorkflowId: wf.id });
      const jobs = new GenerationService(f.db, f.projects, f.assets, settings, () => {});
      const stage = author.save({
        videoId: f.video.id,
        stage: 'assets',
        content: [
          {
            name: ' Ｇｉｒｌ ',
            type: 'character',
            description: 'New description',
            prompt: 'new prompt',
          },
        ],
      });
      const input = {
        videoId: f.video.id,
        stage: 'assets' as const,
        assetsStageId: stage.id,
        assetResolutions: [
          { rowIndex: 0, assetId: old.id, expectedRevision: old.revision, action },
        ],
      };
      author.confirm(input, (id) => jobs.generateAsset({ assetId: id }));
      author.confirm(input, (id) => jobs.generateAsset({ assetId: id }));
      const saved = f.db.require<Asset>('asset', old.id);
      expect(saved.prompt).toBe(action === 'skip' ? 'old prompt' : '');
      if (action !== 'skip') expect(saved.design).toBe('new prompt');
      expect(saved.adoptedVersionId).toBe(v.id);
      expect(f.db.list('asset_version', old.id)).toHaveLength(1);
      expect(f.db.list<Asset>('asset', f.project.id)).toHaveLength(1);
      const queued = f.db.list<Job>('job').filter((j) => j.assetId === old.id);
      expect(queued).toHaveLength(action === 'new_version' ? 1 : 0);
      if (queued.length) expect(queued[0].snapshot.prompt).toContain('new prompt');
    }),
);

test('unresolved, stale, duplicate, and failed generation confirmations are atomic', async () =>
  withContinuousFixture(async (f) => {
    const author = new AuthoringService(
      f.db,
      f.projects,
      new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} }),
      {} as any,
    );
    author.save({ videoId: f.video.id, stage: 'script', content: 'Story' });
    const old = f.assets.create({
        projectId: f.project.id,
        videoId: f.video.id,
        name: 'Girl',
        type: 'character',
        description: 'Old',
        prompt: 'Old',
      }),
      row = { name: 'Girl', type: 'character', description: 'New', prompt: 'New' };
    const stage = author.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [{ ...row, name: 'New prop' }, row],
    });
    expect(() => author.confirm({ videoId: f.video.id, stage: 'assets' })).toThrow(
      expect.objectContaining({ code: 'ASSET_CONFLICT' }),
    );
    expect(f.db.list('asset', f.project.id)).toHaveLength(1);
    const input = {
      videoId: f.video.id,
      stage: 'assets' as const,
      assetsStageId: stage.id,
      assetResolutions: [
        {
          rowIndex: 1,
          assetId: old.id,
          expectedRevision: old.revision,
          action: 'new_version' as const,
        },
      ],
    };
    expect(() =>
      author.confirm(input, () => {
        throw Error('workflow missing');
      }),
    ).toThrow('workflow missing');
    expect(f.db.require('asset', old.id)).toEqual(old);
    expect(f.db.list('asset', f.project.id)).toHaveLength(1);
    expect(author.latest(f.video.id, 'assets')?.status).toBe('pending_confirmation');
    f.assets.save({ ...old, prompt: 'Manual edit' });
    expect(() => author.confirm(input, () => {})).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    author.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [row, { ...row, name: ' girl ' }],
    });
    expect(() => author.confirm({ videoId: f.video.id, stage: 'assets' })).toThrow(
      expect.objectContaining({ code: 'DUPLICATE_ASSET_ROWS' }),
    );
    expect(() => author.confirm(input)).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
  }));

test('shared same-name reuse changes only the episode copy; foreign targets cannot be selected', async () =>
  withContinuousFixture(async (f) => {
    const author = new AuthoringService(
      f.db,
      f.projects,
      new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} }),
      {} as any,
    );
    author.save({ videoId: f.video.id, stage: 'script', content: 'Story' });
    const shared = f.assets.create({
        projectId: f.project.id,
        name: 'Girl',
        type: 'character',
        description: 'Shared',
        prompt: 'Shared',
      }),
      v = await f.assets.addVersion(shared.id, resolve('tests/fixtures/visuals/forest.png')),
      source = f.assets.save({ ...shared, adoptedVersionId: v.id });
    const stage = author.save({
      videoId: f.video.id,
      stage: 'assets',
      content: [{ name: 'Girl', type: 'character', description: 'Episode', prompt: 'Episode' }],
    });
    const other = f.projects.createVideo({ projectId: f.project.id, title: 'Other' }),
      foreign = f.assets.create({
        projectId: f.project.id,
        videoId: other.id,
        name: 'Girl',
        type: 'character',
        description: 'Foreign',
      });
    expect(() =>
      author.confirm({
        videoId: f.video.id,
        stage: 'assets',
        assetsStageId: stage.id,
        assetResolutions: [
          {
            rowIndex: 0,
            assetId: foreign.id,
            expectedRevision: foreign.revision,
            action: 'overwrite',
          },
        ],
      }),
    ).toThrow(expect.objectContaining({ code: 'ASSET_CONFLICT_CHANGED' }));
    author.confirm({
      videoId: f.video.id,
      stage: 'assets',
      assetsStageId: stage.id,
      assetResolutions: [
        { rowIndex: 0, assetId: source.id, expectedRevision: source.revision, action: 'overwrite' },
      ],
    });
    expect(f.db.require('asset', source.id)).toEqual(source);
    expect(
      f.db.list<Asset>('asset', f.project.id).find((a) => a.videoId === f.video.id),
    ).toMatchObject({
      name: 'Girl',
      design: 'Episode',
      prompt: '',
      sourceAssetVersionId: v.id,
      adoptedVersionId: v.id,
    });
  }));

test('local candidates take precedence and ambiguous matches require an explicit target', async () =>
  withContinuousFixture(async (f) => {
    const author = new AuthoringService(
      f.db,
      f.projects,
      new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} }),
      {} as any,
    );
    author.save({ videoId: f.video.id, stage: 'script', content: 'Story' });
    const data = {
        projectId: f.project.id,
        name: 'Girl',
        type: 'character' as const,
        description: 'Old',
        prompt: 'Old',
      },
      shared = f.assets.create(data),
      a = f.assets.create({ ...data, videoId: f.video.id }),
      b = f.assets.create({ ...data, videoId: f.video.id });
    f.assets.create({ ...data, type: 'prop', videoId: f.video.id });
    const row = { name: ' girl ', type: 'character' as const, description: 'New', prompt: 'New' },
      stage = author.save({ videoId: f.video.id, stage: 'assets', content: [row] });
    expect(
      extractionCandidates(row, f.db.list<Asset>('asset', f.project.id), f.video.id).map(
        (a) => a.id,
      ),
    ).toEqual([a.id, b.id]);
    expect(() => author.confirm({ videoId: f.video.id, stage: 'assets' })).toThrow(
      expect.objectContaining({ code: 'ASSET_CONFLICT' }),
    );
    author.confirm({
      videoId: f.video.id,
      stage: 'assets',
      assetsStageId: stage.id,
      assetResolutions: [
        { rowIndex: 0, assetId: b.id, expectedRevision: b.revision, action: 'overwrite' },
      ],
    });
    expect(f.db.require('asset', a.id)).toEqual(a);
    expect(f.db.require('asset', shared.id)).toEqual(shared);
    expect(f.db.require<Asset>('asset', b.id)).toMatchObject({ design: 'New', prompt: '' });
    expect(f.db.list('asset', f.project.id)).toHaveLength(4);
  }));
