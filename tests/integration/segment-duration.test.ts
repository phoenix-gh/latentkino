import { test, expect } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
test('editing segment duration persists and invalidates confirmation; invalid durations are rejected', () => {
  const db = openDatabase(':memory:');
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      v = ps.createVideo({ projectId: p.id, title: 'V', brief: 'B' }),
      s = ps.workspace(v.id).segments[0];
    db.put('video', v.id, { ...v, stageStates: { plan: 'confirmed' } }, v.revision);
    const saved = ps.saveSegment({ ...s, plannedSeconds: 6.5 });
    expect(saved.plannedSeconds).toBe(6.5);
    expect(saved.confirmedRevision).toBeUndefined();
    expect(ps.workspace(v.id).video.stageStates.plan).not.toBe('confirmed');
    for (const seconds of [0, -1, NaN, Infinity])
      expect(() => ps.saveSegment({ ...saved, plannedSeconds: seconds })).toThrow();
    expect(ps.workspace(v.id).segments[0].plannedSeconds).toBe(6.5);
  } finally {
    db.close();
  }
});
