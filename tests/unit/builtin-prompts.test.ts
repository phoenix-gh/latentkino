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

test('即梦 Seedance 写法的参考生视频模板固定禁止拼接故事板', () => {
  const file = BUILTIN_FILES.find((item) => item.path === 'adapters/seedance-omni/Reference.md');
  expect(file?.template?.systemPrompt).toContain(
    '仅参考其镜头设计、动作节奏、景别和运镜，禁止直接拼接故事板图片。',
  );
  expect(file?.template?.taskPrompt).toContain('{{storyboard_grid}}');
});
