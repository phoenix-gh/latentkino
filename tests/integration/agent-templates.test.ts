import { afterEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import { CreativeSchemeService } from '../../src/features/prompts/creative-scheme-service';
import { AgentTemplateService } from '../../src/features/agent/template-service';
import { GENERAL_SCHEME_ID } from '../../src/features/prompts/scheme-catalog';

const cleanup: (() => void)[] = [];

afterEach(() => {
  cleanup.splice(0).forEach((action) => action());
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mk-agent-templates-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const service = new AgentTemplateService(
    db,
    new PromptOverrideService(db),
    new CreativeSchemeService(db),
  );
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { service };
}

test('built-in schemes list their effective templates and stay read-only', () => {
  const { service } = fixture();
  const schemes = service.listSchemes();
  expect(schemes.find((scheme) => scheme.id === GENERAL_SCHEME_ID)).toMatchObject({
    custom: false,
  });
  const adventure = service.getScheme({ schemeId: 'builtin:scheme:adventure-serial' });
  expect(adventure.editable).toBe(false);
  const script = adventure.operations.find((entry) => entry.operation === 'script')!;
  expect(script).toMatchObject({ inherited: false, path: 'schemes/adventure-serial/script.md' });
  // 冒险连续剧没有自己的持续镜头模板，使用通用方案的。
  const continuous = adventure.operations.find((entry) => entry.family === 'continuous')!;
  expect(continuous.inherited).toBe(true);
  expect(continuous.path.startsWith('schemes/general/')).toBe(true);
  const template = service.getTemplate({ path: script.path });
  expect(template.editable).toBe(false);
  expect(template.placeholders.some((item) => item.usage === '{{context_json}}')).toBe(true);
  expect(() =>
    service.saveTemplate({
      path: script.path,
      systemPrompt: '改写',
      taskPrompt: '{{context_json}}',
      expectedRevision: 0,
    }),
  ).toThrow('只能修改自定义方案');
});

test('creates a scheme, updates its info and saves validated templates', () => {
  const { service } = fixture();
  const scheme = service.createScheme({ name: '竖屏短剧', sourceSchemeId: GENERAL_SCHEME_ID });
  expect(scheme).toMatchObject({ name: '竖屏短剧', custom: true, editable: true });
  const updated = service.updateSchemeInfo({
    schemeId: scheme.id,
    description: '60 秒竖屏都市情感短剧：强钩子开场、反转收尾。',
    expectedRevision: scheme.revision!,
  });
  expect(updated.description).toContain('强钩子');
  expect(() =>
    service.updateSchemeInfo({
      schemeId: GENERAL_SCHEME_ID,
      name: '改名',
      expectedRevision: 0,
    }),
  ).toThrow('内置方案');

  const script = scheme.operations.find((entry) => entry.operation === 'script')!;
  const template = service.getTemplate({ path: script.path });
  expect(template.editable).toBe(true);
  const systemPrompt = '你是竖屏短剧编剧，开场三秒必须出现冲突。';
  const preview = service.previewTemplate({
    path: script.path,
    systemPrompt,
    taskPrompt: template.current.taskPrompt,
  });
  expect(preview.system).toBe(systemPrompt);
  expect(() =>
    service.previewTemplate({
      path: script.path,
      systemPrompt,
      taskPrompt: '{{not_a_placeholder}}',
    }),
  ).toThrow();
  const saved = service.saveTemplate({
    path: script.path,
    systemPrompt,
    taskPrompt: template.current.taskPrompt,
    expectedRevision: template.revision,
  });
  expect(saved).toMatchObject({ customized: true });
  expect(service.getTemplate({ path: script.path }).current.systemPrompt).toBe(systemPrompt);
  expect(() =>
    service.saveTemplate({
      path: script.path,
      systemPrompt: '再次修改',
      taskPrompt: template.current.taskPrompt,
      expectedRevision: template.revision,
    }),
  ).toThrow();
});

test('asset templates of a custom scheme can be read, previewed and saved', () => {
  const { service } = fixture();
  const scheme = service.createScheme({ name: '短剧素材', sourceSchemeId: GENERAL_SCHEME_ID });
  expect(scheme.assets.length).toBeGreaterThan(0);
  for (const asset of scheme.assets) {
    const template = service.getTemplate({ path: asset.path });
    expect(template.editable).toBe(true);
    const preview = service.previewTemplate({ path: asset.path, ...template.current });
    expect(typeof preview.task).toBe('string');
  }
  const asset = scheme.assets[0];
  const template = service.getTemplate({ path: asset.path });
  const saved = service.saveTemplate({
    path: asset.path,
    systemPrompt: template.current.systemPrompt,
    taskPrompt: `${template.current.taskPrompt}\n竖屏构图，人物占画面三分之二。`,
    expectedRevision: template.revision,
  });
  expect(saved.customized).toBe(true);
});
