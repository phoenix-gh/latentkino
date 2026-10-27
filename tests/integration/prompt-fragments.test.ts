import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { PromptFragmentService } from '../../src/features/prompts/fragment-service';

test('fragment copies are independent, builtins are protected and writes use revisions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-fragments-'));
  const database = openDatabase(join(directory, 'studio.sqlite'));
  try {
    const service = new PromptFragmentService(database);
    const builtin = service.list().find((fragment) => fragment.builtin)!;
    expect(builtin).toBeDefined();
    expect(() =>
      service.save({ ...builtin, content: '修改', expectedRevision: builtin.revision }),
    ).toThrow(/内置/);
    expect(() => service.remove({ id: builtin.id, expectedRevision: builtin.revision })).toThrow(
      /内置/,
    );
    const fragment = service.save({
      name: '环境',
      content: '中文\n{{visual_style}}',
      tags: ['光线'],
      description: '测试',
    });
    const insertedCopy = fragment.content;
    const updated = service.save({
      ...fragment,
      content: '新内容',
      expectedRevision: fragment.revision,
    });
    expect(() =>
      service.save({ ...fragment, content: '过期', expectedRevision: fragment.revision }),
    ).toThrow(/更新/);
    expect(service.list({ search: '光线' }).map((item) => item.id)).toContain(fragment.id);
    service.remove({ id: updated.id, expectedRevision: updated.revision });
    expect(service.list().map((item) => item.id)).not.toContain(fragment.id);
    expect(insertedCopy).toBe('中文\n{{visual_style}}');
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
