import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { getProductionFlow } from '../../src/shared/production-flows';
import { AuthoringService } from '../../src/features/authoring/service';

test('continuous starts with one real shot and no fabricated stage confirmations', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-cont-project-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db),
      p = projects.create({ name: 'P' });
    const v = projects.createVideo({ projectId: p.id, title: 'C', productionMode: 'continuous' }),
      w = projects.workspace(v.id);
    expect(w.shots).toHaveLength(1);
    expect(w.segments[0].shotId).toBe(w.shots[0].id);
    expect(w.video.continuous?.firstMode).toBe('T2VA');
    expect(w.video.stageStates.script).toBeUndefined();
    expect(getProductionFlow(v).stages).toEqual(['brief', 'plan', 'export']);
    const old = projects.createVideo({ projectId: p.id, title: 'Old' });
    expect(getProductionFlow(old).mode).toBe('storyboard');
    expect(() => projects.saveVideo({ ...v, productionMode: 'storyboard' })).toThrow();
    expect(() =>
      projects.createVideo({ projectId: p.id, title: 'Future', productionMode: 'cinematic' }),
    ).toThrow();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('new storyboard plans group execution parts under their actual story shot', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-shot-plan-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db),
      p = projects.create({ name: 'P' });
    db.put('workflow', 'caps', {
      enabled: true,
      maxSeconds: 3,
      minSeconds: 1,
      durationOptions: [],
    });
    projects.save({ ...p, videoWorkflowId: 'caps' });
    const v = projects.createVideo({ projectId: p.id, title: 'S' }),
      author = new AuthoringService(db, projects, {} as any, {} as any);
    author.applyPlan(v.id, [
      { title: '长镜头', description: '持续移动', seconds: 5 },
      { title: '另一镜头', description: '特写', seconds: 2 },
    ]);
    const w = projects.workspace(v.id);
    expect(w.segments).toHaveLength(3);
    expect(w.segments[0].shotId).toBe(w.segments[1].shotId);
    expect(w.segments[2].shotId).not.toBe(w.segments[0].shotId);
    expect(w.shots.some((s) => s.id === w.segments[0].shotId)).toBe(true);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
