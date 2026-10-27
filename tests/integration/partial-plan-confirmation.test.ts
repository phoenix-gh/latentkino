import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { test, expect } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { AuthoringService } from '../../src/features/authoring/service';
test('current segment confirmation ignores incomplete siblings without confirming the whole plan', () => {
  const db = openDatabase(':memory:');
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      first = ps.workspace(v.id).segments[0],
      second = ps.newSegment(v.id, 1, 'Second', 5),
      author = new AuthoringService(db, ps, {} as any, {} as any);
    db.put('video', v.id, { ...v, stageStates: { assets: 'confirmed' } }, v.revision);
    ps.saveSegment({ ...first, description: 'shot', prompts: { ...first.prompts, en: 'prompt' } });
    author.confirm({ videoId: v.id, stage: 'plan', segmentIds: [first.id] });
    let w = ps.workspace(v.id);
    expect(w.segments[0].confirmedRevision).toBe(w.segments[0].revision);
    expect(w.segments[1].confirmedRevision).toBeUndefined();
    expect(w.video.stageStates.plan).not.toBe('confirmed');
    db.put('comfy_service', 'service', {
      name: '隔离服务',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const workflow = db.put('workflow', 'workflow', {
      name: 'test',
      serviceId: 'service',
      outputType: 'video',
      enabled: true,
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
      maxSeconds: 100,
      durationOptions: [],
      maxReferences: 0,
    }).data;
    const jobs = new GenerationService(
      db,
      ps,
      {} as any,
      new SettingsService(db, '', { get: () => '', set: () => {} }),
      () => {},
    );
    expect(
      jobs.enqueue({
        videoId: v.id,
        segmentIds: [first.id],
        mode: 'T2VA',
        workflowId: workflow.id,
      }),
    ).toHaveLength(1);
    expect(() =>
      jobs.enqueue({
        videoId: v.id,
        segmentIds: [second.id],
        mode: 'T2VA',
        workflowId: workflow.id,
      }),
    ).toThrow('当前段落有修改');

    expect(() => author.confirm({ videoId: v.id, stage: 'plan' })).toThrow('Second');
    expect(() => author.confirm({ videoId: v.id, stage: 'plan', segmentIds: [] })).toThrow();
    expect(() =>
      author.confirm({ videoId: v.id, stage: 'plan', segmentIds: ['foreign'] }),
    ).toThrow();
    ps.saveSegment({
      ...second,
      description: 'shot',
      prompts: { ...second.prompts, en: 'prompt' },
    });
    author.confirm({ videoId: v.id, stage: 'plan', segmentIds: [second.id] });
    w = ps.workspace(v.id);
    expect(w.video.stageStates.plan).toBe('confirmed');
    author.save({ videoId: v.id, stage: 'plan', content: [] });
    expect(() =>
      jobs.enqueue({
        videoId: v.id,
        segmentIds: [first.id],
        mode: 'T2VA',
        workflowId: workflow.id,
      }),
    ).toThrow('当前段落有修改');
  } finally {
    db.close();
  }
});
