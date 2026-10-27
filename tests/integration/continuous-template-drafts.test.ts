import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import {
  resolveVideoRequest,
  resolveVideoValues,
} from '../../src/features/prompts/request-resolver';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { SettingsService } from '../../src/features/settings/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { join } from 'node:path';

test('template variables expand once and never recursively interpret user text', async () =>
  withContinuousFixture(async (fixture) => {
    new PromptPresetService(fixture.db).initializeVideo(fixture.video.id);
    const request = resolveVideoRequest(fixture.db, {
      videoId: fixture.video.id,
      operation: 'continuous:image',
      values: { visual_style: '水彩 {{unknown}}', context_json: '真实上下文' },
      templateOverride: { systemPrompt: '遵循{{visual_style}}', taskPrompt: '{{context_json}}' },
    });
    expect(request.messages[0].content).toBe('遵循水彩 {{unknown}}');
    expect(request.messages[1].content).toBe('真实上下文');
  }));

test('reading current values remains available while the template draft has an unfinished token', async () =>
  withContinuousFixture(async (fixture) => {
    const values = resolveVideoValues(fixture.db, {
      videoId: fixture.video.id,
      operation: 'continuous:idea',
      values: { creative: '真实创意', context_json: '{}' },
      templateOverride: { systemPrompt: '{{', taskPrompt: '{{unknown}}' },
    });
    expect(values.creative).toBe('真实创意');
    expect(values.output_requirements).toContain('中文');
  }));

test.each([
  { draft: '{{', code: 'INVALID_PLACEHOLDER' },
  { draft: '{{unknown}}', code: 'UNKNOWN_PLACEHOLDER' },
  // 模型规范变量已移除，旧草稿中的 model_guide 视为未知占位符。
  { draft: '{{model_guide}}', code: 'UNKNOWN_PLACEHOLDER' },
  { draft: '{{source_prompt}}', code: 'MISSING_PLACEHOLDER_VALUE' },
])(
  'an invalid template draft %j preserves base current values while full preview stays strict',
  async ({ draft, code }) =>
    withContinuousFixture(async (fixture) => {
      const presets = new PromptPresetService(fixture.db);
      presets.initializeVideo(fixture.video.id);
      const settings = new SettingsService(fixture.db, join(fixture.root, 'media'), {
        get: () => '',
        set: () => {},
      });
      const authoring = new ContinuousAuthoringService(
        fixture.db,
        fixture.projects,
        settings,
        new LlmClient(),
        fixture.assets,
        presets,
      );
      const input = {
        videoId: fixture.video.id,
        operation: 'continuous:image' as const,
        templateOverride: { systemPrompt: draft, taskPrompt: '{{context_json}}' },
      };
      const context = authoring.templateContext(input);
      expect(context.currentValues.creative).toBe(fixture.video.brief);
      expect(context.currentValues.context_json).toContain(fixture.video.brief);
      await expect(authoring.preview(input)).rejects.toMatchObject({ code });
      await expect(authoring.generate(input)).rejects.toMatchObject({ code });
    }),
);
