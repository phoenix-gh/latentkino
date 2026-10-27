import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { ProjectService } from '../../src/features/projects/service';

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

test('video copies render once and reject repeated large placeholders', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-prompt-limit-'));
  const db = openDatabase(join(root, 'db.sqlite'));
  try {
    const projects = new ProjectService(db);
    const project = projects.create({ name: 'P' });
    const video = projects.createVideo({ projectId: project.id, title: 'V' });
    const presets = new PromptPresetService(db);
    const config = presets.initializeVideo(video.id);
    const saved = presets.saveOperation({
      videoId: video.id,
      operation: 'script',
      systemPrompt: '你是 {{project_name}} 的编剧。',
      taskPrompt: '创意：{{brief}}',
      expectedRevision: config.revision,
    });
    const service = new PromptTemplateService(db).forVideo(video.id);
    // 正文中的双花括号属于用户内容，只替换一次，不再次展开。
    expect(
      service.messages('script', { project_name: '森林', brief: '门上写着 {{width}}' }),
    ).toEqual([
      { role: 'system', content: '你是 森林 的编剧。' },
      { role: 'user', content: '创意：门上写着 {{width}}' },
    ]);
    presets.saveOperation({
      videoId: video.id,
      operation: 'script',
      systemPrompt: '分析',
      taskPrompt: '{{brief}}'.repeat(3),
      expectedRevision: saved.revision,
    });
    expect(() => service.messages('script', { brief: 'x'.repeat(800000) })).toThrow(
      expect.objectContaining({ code: 'PROMPT_TOO_LARGE' }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
