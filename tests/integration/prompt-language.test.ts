/**
 * 提示词编写语言设置：只作用于 H3 写法的最终提示词。默认双语；选中文或英文后，H3 请求的输出要求
 * 只要那一种语言，写回时提交这一种，另一种语言的旧内容保留并标为需要重新翻译。
 * 通用视频写法和分镜图提示词始终写双语。
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { buildPromptExampleValues } from '../../src/features/prompts/placeholder-catalog';

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-prompt-language-'));
  db = openDatabase(join(root, 'db.sqlite'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

function settingsService() {
  return new SettingsService(db, root, { get: () => '', set: () => {} });
}

test('默认双语，可以改成中文或英文，其他值拒绝', () => {
  const settings = settingsService();
  expect(settings.list().promptLanguage).toBe('bilingual');
  settings.setPromptLanguage('zh');
  expect(settings.list().promptLanguage).toBe('zh');
  expect(() => settings.setPromptLanguage('fr')).toThrow(
    expect.objectContaining({ code: 'INVALID_SETTING' }),
  );
  expect(settings.list().promptLanguage).toBe('zh');
});

test('分镜图提示词不受语言设置影响，始终写双语', () => {
  const templates = new PromptTemplateService(db);
  const values = buildPromptExampleValues('storyboardGrid');
  const text = () =>
    templates
      .request('storyboardGrid', values)
      .messages.map((message) => message.content)
      .join('\n');
  expect(text()).toContain('包含 zh、en 两个非空字符串');
  settingsService().setPromptLanguage('en');
  expect(text()).toContain('包含 zh、en 两个非空字符串');
  expect(text()).not.toContain('只包含 en');
});

/** 一个已规划、写好描述的视频段落和一个 MiniMax H3 视频工作流；设置里只写中文。 */
function setupSegment(reply: string) {
  const projects = new ProjectService(db);
  const settings = settingsService();
  settings.saveProvider({
    name: 'mock',
    baseUrl: 'http://localhost/v1',
    headers: [],
    enabled: true,
    models: [{ id: 'm', model: 'm', name: 'm', timeoutMs: 1000 }],
  });
  settings.setPromptLanguage('zh');
  db.put('workflow', 'h3', {
    name: 'H3',
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
    template: { '1': { class_type: 'MiniMaxH3TextToVideo', inputs: {} } },
  });
  const project = projects.create({ name: 'P' });
  const created = projects.createVideo({ projectId: project.id, title: 'V', brief: '门' });
  db.put(
    'video',
    created.id,
    { ...created, stageStates: { assets: 'confirmed' } },
    created.revision,
  );
  const generate = vi.fn(async (): Promise<string> => reply);
  const author = new AuthoringService(db, projects, settings, { generate } as never);
  author.save({ videoId: created.id, stage: 'plan', content: [] });
  const segment = projects.saveSegment({
    ...projects.workspace(created.id).segments[0],
    generationMode: 'T2VA',
    description: '女孩推门',
    prompts: { zh: '旧中文', en: 'old English', submitLanguage: 'en', syncState: 'synced' },
  });
  const requestText = () => JSON.stringify((generate.mock.calls.at(-1) as unknown[])[2]);
  return { author, videoId: created.id, segmentId: segment.id, requestText };
}

test('H3 写法只写中文：请求只要中文，写回后提交中文，旧英文标为需要重新翻译', async () => {
  const { author, videoId, segmentId, requestText } = setupSegment(
    JSON.stringify({ zh: '新的中文提示词' }),
  );
  const segment = await author.generatePrompts({
    videoId,
    segmentId,
    step: 'adapt',
    workflowId: 'h3',
  });
  expect(requestText()).toContain('只包含 zh 一个非空字符串');
  expect(requestText()).not.toContain('包含 zh、en 两个非空字符串');
  expect(segment.prompts).toMatchObject({
    zh: '新的中文提示词',
    en: 'old English',
    submitLanguage: 'zh',
    syncState: 'outdated',
  });
});

test('通用视频写法不受语言设置影响，仍写双语', async () => {
  const { author, videoId, segmentId, requestText } = setupSegment(
    JSON.stringify({ zh: '中文', en: 'English' }),
  );
  const segment = await author.generatePrompts({ videoId, segmentId, step: 'adapt' });
  expect(requestText()).toContain('包含 zh、en 两个非空字符串');
  expect(requestText()).not.toContain('只包含 zh');
  expect(segment.prompts).toMatchObject({ zh: '中文', en: 'English', submitLanguage: 'en' });
});
