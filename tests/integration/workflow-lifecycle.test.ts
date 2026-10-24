import { GenerationService } from '../../src/features/jobs/service';
import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { WorkflowService } from '../../src/features/workflows/service';
import { SettingsService } from '../../src/features/settings/service';
import { ProjectService } from '../../src/features/projects/service';
test('editing retains workflow identity, removal detaches project defaults and can be restored without changing snapshots', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-workflow-life-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    db.put('comfy_service', 'service', {});
    const service = new WorkflowService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      projects = new ProjectService(db);
    const original = service.save({
      name: 'original',
      serviceId: 'service',
      outputType: 'video',
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
    });
    const project = projects.create({ name: 'bound' });
    db.put(
      'project',
      project.id,
      { ...project, videoWorkflowId: original.id, imageWorkflowId: original.id },
      project.revision,
    );
    db.put('job', 'history', {
      snapshot: { workflow: structuredClone(original) },
      status: 'queued',
    });
    const edited = service.save({ ...original, name: 'edited' });
    expect(edited.id).toBe(original.id);
    expect(edited.revision).toBe(2);
    expect(settings.list().workflows).toHaveLength(1);
    expect(() => service.save({ ...original, name: 'stale' })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    expect(() => service.remove({ workflowId: original.id, revision: original.revision })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    service.remove({ workflowId: edited.id, revision: edited.revision });
    expect(settings.list().workflows).toHaveLength(0);
    expect(settings.list().removedWorkflows).toHaveLength(1);
    expect(db.require<any>('project', project.id).videoWorkflowId).toBeUndefined();
    expect(db.require<any>('project', project.id).imageWorkflowId).toBeUndefined();
    expect(db.require<any>('job', 'history').snapshot.workflow).toEqual(original);
    const jobs = new GenerationService(db, projects, {} as any, settings, () => {});
    expect(() =>
      jobs.trial({ projectId: project.id, workflowId: edited.id, parameters: { prompt: 'test' } }),
    ).toThrow(expect.objectContaining({ code: 'WORKFLOW_DISABLED' }));
    db.put('asset', 'asset', { projectId: project.id, prompt: 'test' });
    const detached = db.require<any>('project', project.id);
    db.put('project', project.id, { ...detached, imageWorkflowId: edited.id }, detached.revision);
    expect(() => jobs.generateAsset({ assetId: 'asset' })).toThrow(
      expect.objectContaining({ code: 'WORKFLOW_NOT_CONFIGURED' }),
    );
    expect(db.list('job')).toHaveLength(1);
    expect(() => service.save({ ...edited, name: 'resurrect' })).toThrow();
    const removed = settings.list().removedWorkflows![0];
    service.restore({ workflowId: removed.id, revision: removed.revision });
    expect(settings.list().workflows[0].name).toBe('edited');
    expect(db.require<any>('project', project.id).videoWorkflowId).toBeUndefined();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
