import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
test('each generation chooses its mode independently of the legacy project mode and snapshots it', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-mode-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const ps = new ProjectService(db),
      assets = new AssetService(db, join(root, 'media')),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      s = ps.workspace(v.id).segments[0];
    const service = settings.saveComfyService({
      name: 'test',
      baseUrl: 'http://localhost:8188',
      headers: [],
      enabled: true,
    });
    const workflow = db.put('workflow', 'workflow', {
      name: 'Both',
      serviceId: service.id,
      outputType: 'video',
      modes: ['T2VA', 'I2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 10,
      durationOptions: [],
      maxReferences: 4,
      enabled: true,
    }).data;
    db.put('project', p.id, { ...p, mode: 'Reference', videoWorkflowId: workflow.id }, p.revision);
    db.put('video', v.id, { ...v, stageStates: { plan: 'confirmed' } }, v.revision);
    db.put(
      'segment',
      s.id,
      {
        ...s,
        plannedSeconds: 5,
        description: 'door',
        prompts: { zh: '门', en: 'door', submitLanguage: 'en', syncState: 'synced' },
        confirmedRevision: s.revision + 1,
      },
      s.revision,
    );
    const jobs = new GenerationService(db, ps, assets, settings, () => {});
    expect(() => jobs.enqueue({ videoId: v.id, segmentIds: [s.id] } as any)).toThrow(
      expect.objectContaining({ code: 'MODE_REQUIRED' }),
    );
    const first = jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode: 'T2VA' } as any)[0];
    expect(first.snapshot).toMatchObject({ mode: 'T2VA' });
    db.put('job', first.id, { ...first, status: 'failed' }, first.revision);
    const mapped = db.put('workflow', 'mapped', { ...workflow, name: 'Mapped' }).data;
    settings.setGenerationDefaults({
      videoWorkflowId: workflow.id,
      videoWorkflowIdsByMode: { T2VA: mapped.id },
    });
    const configuredProject = db.require<any>('project', p.id);
    ps.save({ ...configuredProject, videoWorkflowId: undefined });
    const mappedJob = jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode: 'T2VA' } as any)[0];
    expect(mappedJob.snapshot.workflow).toMatchObject({ id: mapped.id });
    db.put('job', mappedJob.id, { ...mappedJob, status: 'failed' }, mappedJob.revision);
    expect(() => jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode: 'I2VA' } as any)).toThrow(
      expect.objectContaining({ code: 'MISSING_INPUT' }),
    );
    db.put('file', 'file', { mime: 'image/png' });
    const asset = assets.create({ projectId: p.id, type: 'frame', name: '首帧', description: '' }),
      ref = db.put(
        'asset_version',
        'reference',
        { assetId: asset.id, projectId: p.id, fileId: 'file' },
        0,
        asset.id,
      ).data,
      segment = ps.workspace(v.id).segments[0];
    db.put(
      'segment',
      segment.id,
      {
        ...segment,
        references: [{ assetVersionId: ref.id, role: 'first_frame', slot: 0 }],
        confirmedRevision: segment.revision + 1,
      },
      segment.revision,
    );
    const second = jobs.enqueue({ videoId: v.id, segmentIds: [s.id], mode: 'I2VA' } as any)[0];
    expect(second.snapshot).toMatchObject({ mode: 'I2VA' });
    expect(db.require<any>('job', first.id).snapshot.mode).toBe('T2VA');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
