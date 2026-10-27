import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { resolvePrompt } from '../../src/features/prompts/prompt-resolver';
import { buildPromptExampleValues } from '../../src/features/prompts/placeholder-catalog';

let root: string;
let db: StudioDb;
let projects: ProjectService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-prompt-resolver-'));
  db = openDatabase(join(root, 'db.sqlite'));
  projects = new ProjectService(db);
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function createVideo(productionMode?: 'continuous') {
  const project = projects.create({ name: 'P' });
  return projects.createVideo({ projectId: project.id, title: 'V', productionMode });
}

test('分镜环节来自视频副本，没有副本时用内置文件，不再读取旧版全局设置', () => {
  const video = createVideo();
  const values = buildPromptExampleValues('script');
  const request = () => resolvePrompt(db, { operation: 'script', videoId: video.id, values });
  expect(request().template.source).toBe('builtin');

  db.put(
    'preference',
    'llm-template:script',
    { systemPrompt: '全局 {{project_name}}', taskPrompt: '{{brief}}' },
    0,
  );
  expect(request().template.source).toBe('builtin');
  expect(request().messages[0].content).not.toContain('全局');

  const presets = new PromptPresetService(db);
  const config = presets.initializeVideo(video.id);
  presets.saveOperation({
    videoId: video.id,
    operation: 'script',
    systemPrompt: '视频 {{project_name}}',
    taskPrompt: '{{brief}}',
    expectedRevision: config.revision,
  });
  expect(request().template.source).toBe('video');
  expect(request().messages[0].content).toBe('视频 示例项目');
});

test('workflowBinding 不需要数据库，也不读取全局设置', () => {
  db.put('preference', 'llm-template:workflowBinding', { systemPrompt: 'x', taskPrompt: 'y' }, 0);
  const values = buildPromptExampleValues('workflowBinding');
  const withDatabase = resolvePrompt(db, { operation: 'workflowBinding', values });
  const withoutDatabase = resolvePrompt(undefined, { operation: 'workflowBinding', values });
  expect(withDatabase.template.source).toBe('builtin');
  expect(withDatabase.messages).toEqual(withoutDatabase.messages);
});

test('持续镜头环节走视频副本，区分草稿、视频副本与内置方案', () => {
  const video = createVideo('continuous');
  const values = buildPromptExampleValues('continuous:idea');
  const request = (templateOverride?: { systemPrompt: string; taskPrompt: string }) =>
    resolvePrompt(db, {
      operation: 'continuous:idea',
      videoId: video.id,
      values,
      templateOverride,
    });
  expect(request().template.source).toBe('builtin');
  expect(request({ systemPrompt: '草稿', taskPrompt: '{{creative}}' }).template.source).toBe(
    'override',
  );

  const presets = new PromptPresetService(db);
  const config = presets.initializeVideo(video.id);
  presets.saveOperation({
    videoId: video.id,
    operation: 'continuous:idea',
    systemPrompt: '视频副本',
    taskPrompt: '{{creative}}',
    expectedRevision: config.revision,
  });
  expect(request().template.source).toBe('video');
  expect(request().messages[0].content).toBe('视频副本');
});

test('拒绝未知环节、缺少视频的持续镜头环节以及旧版环节的草稿覆盖', () => {
  const values = buildPromptExampleValues('script');
  expect(() => resolvePrompt(db, { operation: 'unknown' as 'script', values })).toThrow(
    expect.objectContaining({ code: 'INVALID_TEMPLATE' }),
  );
  expect(() => resolvePrompt(db, { operation: 'continuous:idea', values })).toThrow(
    expect.objectContaining({ code: 'INVALID_TEMPLATE' }),
  );
  expect(() =>
    resolvePrompt(db, {
      operation: 'script',
      values,
      templateOverride: { systemPrompt: 'a', taskPrompt: 'b' },
    }),
  ).toThrow(expect.objectContaining({ code: 'INVALID_TEMPLATE' }));
});
