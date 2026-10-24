import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { H3_KEYS } from '../../src/features/prompts/h3-catalog';
test('H3 templates are separate from general and legacy templates, persist independently and restore per mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-h3-')),
    path = join(root, 'db.sqlite');
  let db = openDatabase(path);
  try {
    db.put('preference', 'llm-template:promptGeneration', {
      systemPrompt: 'old shared override',
      taskPrompt: 'old shared task',
    });
    let service = new PromptTemplateService(db);
    const initial = service.list('h3');
    expect(initial.map((t) => t.key)).toEqual(H3_KEYS);
    expect(service.list().map((t) => t.key)).toEqual([
      'script',
      'storyboard',
      'assets',
      'plan',
      'translate',
    ]);
    expect(new Set(initial.map((t) => t.systemPrompt)).size).toBe(5);
    for (const template of initial) {
      const preview = service.preview(template);
      expect(preview.system).not.toContain('old shared override');
      expect(preview.system).not.toContain('{{');
      expect(preview.task).not.toContain('{{');
      expect(preview.task).toContain(template.key.slice(3));
      expect(preview.task).toContain('5.00');
      if (template.key === 'h3:Reference') expect(preview.system).toContain('retention_analysis');
    }
    const saved = service.save({
      key: 'h3:T2VA',
      systemPrompt: 'custom only',
      taskPrompt: '{{shot_description}}',
      expectedRevision: 0,
    });
    expect(service.messages('h3:T2VA', { shot_description: '门' })).toEqual([
      { role: 'system', content: 'custom only' },
      { role: 'user', content: '门' },
    ]);
    expect(service.get('h3:I2VA')).toEqual(initial[1]);
    expect(() => service.save({ ...saved, expectedRevision: 0 })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    expect(() =>
      service.save({
        key: 'promptGeneration',
        systemPrompt: 'old',
        taskPrompt: 'old',
        expectedRevision: 1,
      }),
    ).toThrow(expect.objectContaining({ code: 'TEMPLATE_NOT_EDITABLE' }));
    db.close();
    db = openDatabase(path);
    service = new PromptTemplateService(db);
    expect(service.get('h3:T2VA').systemPrompt).toBe('custom only');
    service.save({ key: 'h3:T2VA', ...initial[0].defaults, expectedRevision: saved.revision });
    expect(service.get('h3:T2VA').customized).toBe(false);
    expect(service.get('h3:I2VA')).toEqual(initial[1]);
    expect(db.require<any>('preference', 'llm-template:promptGeneration').systemPrompt).toBe(
      'old shared override',
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
