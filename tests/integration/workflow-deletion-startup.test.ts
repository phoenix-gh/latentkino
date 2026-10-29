import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { createRouter } from '../../src/runner/router';
import { WorkflowService } from '../../src/features/workflows/service';
import { ProjectService } from '../../src/features/projects/service';
import type { Job, Project, Workflow } from '../../src/shared/domain';

test('startup permanently removes previously deleted workflows without touching job snapshots', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-workflow-deletion-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  let application: ReturnType<typeof createRouter> | undefined;
  try {
    const workflows = new WorkflowService(db);
    const workflow = workflows.save({
      name: '旧已移除工作流',
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
    });
    const retained = workflows.save({ ...workflow, id: undefined, name: '保留工作流' });
    db.put('workflow', workflow.id, { ...workflow, enabled: false }, workflow.revision);
    const project = new ProjectService(db).create({ name: '已有项目' });
    db.put('project', project.id, { ...project, videoWorkflowId: workflow.id }, project.revision);
    db.put('preference', 'generation-defaults', { value: { videoWorkflowId: workflow.id } });
    db.put(
      'workflow_inspection',
      'removed-inspection',
      { workflowId: workflow.id },
      0,
      workflow.id,
    );
    const history = db.put('job', 'history', {
      projectId: project.id,
      status: 'succeeded',
      snapshot: { workflow: structuredClone(workflow) },
    }).data;

    application = createRouter(db, root, Buffer.alloc(32, 3), () => {});

    expect(db.get('workflow', workflow.id)).toBeUndefined();
    expect(db.list('workflow_inspection')).toEqual([]);
    expect(db.require<Project>('project', project.id).videoWorkflowId).toBeUndefined();
    expect(application.settings.list().generationDefaults?.videoWorkflowId).toBeUndefined();
    expect(application.settings.list()).not.toHaveProperty('removedWorkflows');
    expect(application.routes.workflows).not.toHaveProperty('restore');
    expect(db.require<Workflow>('workflow', retained.id)).toEqual(retained);
    expect(db.require<Job>('job', history.id)).toEqual(history);
  } finally {
    if (application) application.dispose();
    else db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
