/**
 * 检查 src/prompts/builtin 下的内置提示词文件：格式正确、环节存在、占位符可用，
 * 避免改错文件后要到实际生成时才发现。
 */
import { describe, expect, test } from 'vitest';
import { BUILTIN_FILES, parseBuiltinFile } from '../../src/features/prompts/builtin-content';
import {
  ADAPTER_REWRITE_OPERATION_KEY,
  getOperation,
  operationVariableKeys,
} from '../../src/features/prompts/operations';
import { validateTemplateText } from '../../src/features/prompts/template-runtime';
import { GENERATION_MODES } from '../../src/shared/generation-modes';
import { readFileSync } from 'node:fs';
import { renderBuiltinPrompts } from '../../scripts/builtin-prompts.mjs';

const MODES = GENERATION_MODES.map(([mode]) => mode as string);

describe('文件格式', () => {
  test('解析元信息、两节正文，并统一 Windows 换行', () => {
    const file = parseBuiltinFile(
      'schemes/demo/script.md',
      '---\r\noperation: script\r\nmodes: [T2VA, I2VA]\r\n---\r\n\r\n## 系统提示词\r\n\r\n第一行\r\n第二行\r\n\r\n## 任务提示词\r\n\r\n{{brief}}\r\n',
    );
    expect(file.meta).toEqual({ operation: 'script', modes: ['T2VA', 'I2VA'] });
    expect(file.template).toEqual({ systemPrompt: '第一行\n第二行', taskPrompt: '{{brief}}' });
  });

  test('图片提示词模板只有一节“## 图片提示词”，正文整体作为提示词', () => {
    const file = parseBuiltinFile(
      'schemes/demo/asset-character-image-prompt.md',
      '---\noperation: asset:character:imagePrompt\n---\n\n## 图片提示词\n\n角色参考图\n\n画风：{{visual_style}}\n',
    );
    expect(file.template).toEqual({
      systemPrompt: '角色参考图\n\n画风：{{visual_style}}',
      taskPrompt: '',
    });
  });

  test.each([
    [
      '图片提示词模板写成两节',
      '---\noperation: asset:scene:imagePrompt\n---\n\n## 系统提示词\n\na\n\n## 任务提示词\n\nb',
    ],
    ['文字环节写成图片提示词', '---\noperation: script\n---\n\n## 图片提示词\n\na'],
    [
      '图片提示词前有多余内容',
      '---\noperation: asset:prop:imagePrompt\n---\n说明\n## 图片提示词\n\na',
    ],
  ])('%s时报错并指出文件', (_label, raw) => {
    expect(() => parseBuiltinFile('schemes/demo/bad.md', raw)).toThrow(/schemes\/demo\/bad\.md/);
  });

  test('只有元信息的文件没有正文', () => {
    expect(parseBuiltinFile('a/_scheme.md', '---\nname: 通用\n---\n').template).toBeUndefined();
  });

  test.each([
    ['缺少元信息', '## 系统提示词\n\na\n\n## 任务提示词\n\nb'],
    ['元信息未闭合', '---\nname: x\n## 系统提示词'],
    ['缺少任务节', '---\nname: x\n---\n\n## 系统提示词\n\na'],
    ['两节顺序颠倒', '---\nname: x\n---\n\n## 任务提示词\n\nb\n\n## 系统提示词\n\na'],
    ['正文前有多余内容', '---\nname: x\n---\n说明\n## 系统提示词\n\na\n\n## 任务提示词\n\nb'],
  ])('%s时报错并指出文件', (_label, raw) => {
    expect(() => parseBuiltinFile('schemes/demo/bad.md', raw)).toThrow(/schemes\/demo\/bad\.md/);
  });
});

test('生成的模块与 Markdown 文件一致（不一致时运行 npm run prompts:build）', () => {
  expect(readFileSync('src/prompts/builtin/files.generated.ts', 'utf8')).toBe(
    renderBuiltinPrompts(),
  );
});

describe('内置文件内容', () => {
  test('方案与工具模板中的镜头时间统一写成两位秒数，如 00-02s、02-03.5s', () => {
    // 剧本的“[00-02s] 名称”、分镜 motionIntent 的“00-02s：画面”共用这一种写法（ADR-0004）；
    // 模型适配器里的 00:00.000 是目标模型自己的格式，不在此列。
    const timeRange = /\d+(?:\.\d+)?\s*[-–~]\s*\d+(?:\.\d+)?\s*s\b/g;
    const canonical = /^\d{2}(?:\.\d)?-\d{2}(?:\.\d)?s$/;
    const files = BUILTIN_FILES.filter(
      (file) =>
        file.template && (file.path.startsWith('schemes/') || file.path.startsWith('tools/')),
    );
    for (const file of files) {
      const text = `${file.template!.systemPrompt}\n${file.template!.taskPrompt}`;
      for (const [range] of text.matchAll(timeRange))
        expect(range, `${file.path} 的时间写法`).toMatch(canonical);
      expect(text, `${file.path} 应给出具体时间示例`).not.toMatch(/\[起止秒数\]|\[镜头序号\]/);
    }
  });

  test('方案与工具中的每个模板都对应已登记的环节，占位符可用', () => {
    const templated = BUILTIN_FILES.filter(
      (file) => file.template && !file.path.startsWith('adapters/'),
    );
    expect(templated.length).toBeGreaterThan(0);
    for (const file of templated) {
      const operation = String(file.meta.operation ?? '');
      expect(getOperation(operation), `${file.path} 的 operation`).toBeDefined();
      const variables = operationVariableKeys(operation);
      expect(() => validateTemplateText(file.template!.systemPrompt, variables)).not.toThrow();
      expect(() => validateTemplateText(file.template!.taskPrompt, variables)).not.toThrow();
    }
  });

  test('适配器目录只包含说明、共用改写模板或按生成类型命名的模板', () => {
    const variables = operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY);
    for (const file of BUILTIN_FILES.filter((entry) => entry.path.startsWith('adapters/'))) {
      const name = file.path.split('/').at(-1)!.replace(/\.md$/, '');
      expect(['_adapter', 'rewrite', ...MODES], file.path).toContain(name);
      if (name === '_adapter') continue;
      expect(file.template, file.path).toBeDefined();
      validateTemplateText(file.template!.systemPrompt, variables);
      validateTemplateText(file.template!.taskPrompt, variables);
    }
  });

  test('通用与广告方案提供宫格故事板模板，并使用格数与行列占位符', () => {
    for (const directory of ['schemes/general', 'schemes/ad']) {
      const file = BUILTIN_FILES.find((item) => item.path === `${directory}/storyboard-grid.md`);
      expect(file?.meta.operation).toBe('storyboardGrid');
      const text = `${file?.template?.systemPrompt}\n${file?.template?.taskPrompt}`;
      for (const placeholder of ['storyboard_grid', 'grid_rows', 'grid_cols', 'panel_count'])
        expect(text).toContain(`{{${placeholder}}}`);
    }
    expect(operationVariableKeys(ADAPTER_REWRITE_OPERATION_KEY)).toContain('storyboard_grid');
  });

  test('内置构图是一段纯文字，编号与目录、类型对应，方案默认构图都存在', () => {
    const compositions = BUILTIN_FILES.filter((file) => file.path.startsWith('compositions/'));
    expect(compositions.length).toBeGreaterThan(0);
    for (const file of compositions) {
      const [, assetType, name] = file.path.replace(/\.md$/, '').split('/');
      expect(file.meta.id, file.path).toBe(`builtin:composition:${assetType}:${name}`);
      expect(file.meta.assetType, file.path).toBe(assetType);
      expect(file.template, file.path).toBeUndefined();
      expect(file.text, file.path).toBeTruthy();
    }
    const ids = new Set(compositions.map((file) => file.meta.id));
    for (const scheme of BUILTIN_FILES.filter((file) => file.path.endsWith('/_scheme.md'))) {
      for (const assetType of ['character', 'scene', 'prop']) {
        const id = scheme.meta[`${assetType}Composition`];
        if (id) expect(ids, `${scheme.path} ${assetType}`).toContain(id);
      }
    }
  });

  test('图片提示词模板只有一份并引用构图，构图占位符只用于图片提示词环节', () => {
    const imagePrompts = BUILTIN_FILES.filter((file) =>
      String(file.meta.operation ?? '').endsWith(':imagePrompt'),
    );
    expect(imagePrompts.length).toBeGreaterThan(0);
    for (const file of imagePrompts) {
      expect(String(file.meta.template).split(':'), file.path).toHaveLength(4);
      expect(`${file.template?.systemPrompt}\n${file.template?.taskPrompt}`, file.path).toContain(
        '{{composition}}',
      );
    }
    expect(operationVariableKeys('asset:character:imagePrompt')).toContain('composition');
    expect(operationVariableKeys('asset:character:design')).not.toContain('composition');
    expect(() =>
      validateTemplateText('{{composition}}', operationVariableKeys('script')),
    ).toThrow();
  });

  test('每个方案目录都有 _scheme.md', () => {
    const schemeDirectories = new Set(
      BUILTIN_FILES.filter((file) => file.path.startsWith('schemes/')).map((file) =>
        file.path.split('/').slice(0, 2).join('/'),
      ),
    );
    for (const directory of schemeDirectories) {
      expect(BUILTIN_FILES.map((file) => file.path)).toContain(`${directory}/_scheme.md`);
    }
  });
});
