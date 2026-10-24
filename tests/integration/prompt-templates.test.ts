import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { PromptTemplateService } from '../../src/features/prompts/service';
test('templates persist independently, substitute once, reject unknown placeholders, and restore defaults', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-prompts-'));
  let db = openDatabase(join(root, 'db.sqlite'));
  try {
    let service = new PromptTemplateService(db);
    const initial = service.list(),
      script = initial.find((t) => t.key === 'script')!,
      storyboard = initial.find((t) => t.key === 'storyboard')!;
    expect(initial).toHaveLength(5);
    const saved = service.save({
      key: 'script',
      systemPrompt: '你是 {{project_name}} 的编剧。',
      taskPrompt: '创意：{{brief}}；时长：{{target_seconds}}。',
      expectedRevision: script.revision,
    });
    expect(saved.customized).toBe(true);
    expect(
      service.messages('script', {
        project_name: '森林',
        brief: '门上写着 {{width}}',
        target_seconds: 0,
      }),
    ).toEqual([
      { role: 'system', content: '你是 森林 的编剧。' },
      { role: 'user', content: '创意：门上写着 {{width}}；时长：0。' },
    ]);
    expect(service.get('storyboard')).toEqual(storyboard);
    expect(() =>
      service.save({
        ...saved,
        taskPrompt: '{{not_a_supported_variable}}',
        expectedRevision: saved.revision,
      }),
    ).toThrow(expect.objectContaining({ code: 'UNKNOWN_PLACEHOLDER' }));
    expect(service.get('script').taskPrompt).toBe(saved.taskPrompt);
    expect(() => service.save({ ...saved, expectedRevision: 0 })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    db.close();
    db = openDatabase(join(root, 'db.sqlite'));
    service = new PromptTemplateService(db);
    expect(service.get('script').systemPrompt).toBe(saved.systemPrompt);
    const current = service.get('script');
    service.save({ key: 'script', ...current.defaults, expectedRevision: current.revision });
    expect(service.get('script').customized).toBe(false);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('preview uses example data and validates missing runtime variables before model calls', () => {
  const service = new PromptTemplateService();
  const template = service.get('script');
  const preview = service.preview({
    key: 'script',
    systemPrompt: template.systemPrompt,
    taskPrompt: '{{brief}} · {{aspect_ratio}}',
  });
  expect(preview.task).toContain('16:9');
  expect(preview.task).not.toContain('{{brief}}');
  expect(() => service.messages('script', {})).toThrow(
    expect.objectContaining({ code: 'MISSING_PLACEHOLDER_VALUE' }),
  );
});
test('repeated large placeholders are rejected before constructing oversized messages', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-prompt-limit-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const service = new PromptTemplateService(db);
    service.save({
      key: 'script',
      systemPrompt: '分析',
      taskPrompt: '{{brief}}'.repeat(3),
      expectedRevision: 0,
    });
    expect(() => service.messages('script', { brief: 'x'.repeat(800000) })).toThrow(
      expect.objectContaining({ code: 'PROMPT_TOO_LARGE' }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
