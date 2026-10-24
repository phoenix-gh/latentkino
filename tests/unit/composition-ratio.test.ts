import { test, expect } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { CompositionService } from '../../src/features/media/composition-service';
test('composition accepts different clip dimensions and uses the first clip dimensions', () => {
  const db = openDatabase(':memory:');
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V' }),
      first = ps.workspace(v.id).segments[0],
      second = ps.newSegment(v.id, 1, 'Second', 5);
    db.put('video', v.id, { ...v, stageStates: { review: 'confirmed' } }, v.revision);
    for (const [i, s] of [first, second].entries()) {
      db.put('result', 'r' + i, {
        videoId: v.id,
        fileId: 'f' + i,
        info: { width: i ? 1728 : 864, height: i ? 960 : 480, durationSeconds: 5 },
      });
      db.put('segment', s.id, { ...s, adoptedResultId: 'r' + i }, s.revision);
    }
    const service = new CompositionService(db, ps, { resolve: () => '/mock' } as any, () => {}),
      plan = service.prepare(v.id);
    expect(plan.spec).toMatchObject({ width: 864, height: 480, aspectRatio: '9:5' });
    expect(plan.estimatedSeconds).toBe(10);
    const r = db.require<any>('result', 'r1');
    db.put('result', r.id, { ...r, info: { ...r.info, width: 480, height: 864 } }, r.revision);
    expect(service.prepare(v.id).resultIds).toEqual(['r0', 'r1']);
    expect(service.prepare(v.id).spec).toMatchObject({ width: 864, height: 480 });
  } finally {
    db.close();
  }
});
