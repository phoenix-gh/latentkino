import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
test('video edits and save-as preserve all operations and isolation across reopen', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-presets-')),
    path = join(root, 'db.sqlite');
  let db = openDatabase(path);
  try {
    const ps = new ProjectService(db),
      p = ps.create({ name: 'P' }),
      a = ps.createVideo({ projectId: p.id, title: 'A', productionMode: 'continuous' }),
      b = ps.createVideo({ projectId: p.id, title: 'B', productionMode: 'continuous' }),
      svc = new PromptPresetService(db);
    const ca = svc.initializeVideo(a.id),
      cb = svc.initializeVideo(b.id),
      old = structuredClone(cb.bundle),
      edited = { systemPrompt: '持续移动，不收镜。', taskPrompt: '{{context_json}}' };
    const changed = svc.saveOperation({
      videoId: a.id,
      operation: 'continuous:continue',
      ...edited,
      expectedRevision: ca.revision,
    });
    expect(svc.getVideo(b.id).bundle).toEqual(old);
    expect(svc.getVersion(ca.sourcePresetVersionId).bundle).toEqual(old);
    const preset = svc.saveAs({
      videoId: a.id,
      name: '缓慢持续',
      description: '试验',
      expectedRevision: changed.revision,
    });
    expect(preset.bundle.operations['continuous:continue']).toEqual(edited);
    expect(preset.bundle.operations['continuous:first']).toEqual(
      old.operations['continuous:first'],
    );
    expect(() =>
      svc.saveAs({ videoId: a.id, name: '缓慢持续', expectedRevision: changed.revision }),
    ).toThrow();
    expect(() =>
      svc.saveOperation({
        videoId: a.id,
        operation: 'continuous:first',
        ...edited,
        expectedRevision: ca.revision,
      }),
    ).toThrow();
    const c = ps.createVideo({ projectId: p.id, title: 'C', productionMode: 'continuous' });
    expect(svc.initializeVideo(c.id, preset.id).bundle).toEqual(changed.bundle);
    expect(() =>
      svc.saveOperation({
        videoId: a.id,
        operation: 'script',
        ...edited,
        expectedRevision: changed.revision,
      }),
    ).toThrow();
    db.close();
    db = openDatabase(path);
    expect(new PromptPresetService(db).getVideo(a.id).bundle).toEqual(changed.bundle);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
