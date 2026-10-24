import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { WorkflowService } from '../../src/features/workflows/service';
test('workflow rejects unusable duration options and dimension multiples', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-workflow-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    db.put('comfy_service', 'service', {});
    const s = new WorkflowService(db),
      base = {
        name: 'test',
        serviceId: 'service',
        outputType: 'video' as const,
        template: { '1': { class_type: 'SaveVideo', inputs: {} } },
        mappings: [],
        outputNodes: ['1'],
        maxSeconds: 10,
      };
    expect(() => s.save({ ...base, durationOptions: [20] })).toThrow(
      expect.objectContaining({ code: 'INVALID_DURATION' }),
    );
    expect(() => s.save({ ...base, widthMultiple: 0 })).toThrow(
      expect.objectContaining({ code: 'INVALID_SPEC' }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
