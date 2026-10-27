/**
 * 提示词重组第 1 期的特征测试：锁定各环节实际请求文本、变量清单、占位符说明和模板来源规则。
 * 重构期间这些快照必须保持不变；任何差异都视为行为回归。
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase, type StudioDb } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { AssetTemplateService } from '../../src/features/prompts/asset-template-service';
import { PROMPT_KEYS, PROMPT_DEFINITIONS } from '../../src/features/prompts/catalog';
import {
  CONTINUOUS_OPERATIONS,
  CONTINUOUS_LABELS,
  CONTINUOUS_VARIABLES,
  continuousDefaults,
} from '../../src/features/prompts/continuous-catalog';
import { H3_FORMATS } from '../../src/features/prompts/h3-catalog';
import {
  ASSET_TEMPLATE_VARIABLES,
  BUILTIN_ASSET_TEMPLATES,
  assetStageOutputRequirements,
} from '../../src/features/prompts/asset-template-catalog';
import { outputRequirements } from '../../src/features/prompts/output-requirements';
import {
  buildFragmentEditorContext,
  buildPromptExampleValues,
  buildTemplateEditorContext,
  promptOperationLabel,
  promptVariables,
} from '../../src/features/prompts/placeholder-catalog';
import { resolveVideoRequest } from '../../src/features/prompts/request-resolver';

const ASSET_OPERATIONS = (['character', 'scene', 'prop'] as const).flatMap((assetType) =>
  (['design', 'imagePrompt'] as const).map((stage) => `asset:${assetType}:${stage}`),
);
const ALL_OPERATIONS = [...PROMPT_KEYS, ...CONTINUOUS_OPERATIONS, ...ASSET_OPERATIONS];

let root: string;
let db: StudioDb;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'mk-prompt-snapshots-'));
  db = openDatabase(join(root, 'db.sqlite'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('环节定义数据', () => {
  test('环节清单、变量与标签', () => {
    expect(PROMPT_KEYS).toMatchSnapshot('PROMPT_KEYS');
    expect(H3_FORMATS).toMatchSnapshot('H3_FORMATS');
    expect(CONTINUOUS_OPERATIONS).toMatchSnapshot('CONTINUOUS_OPERATIONS');
    expect(CONTINUOUS_LABELS).toMatchSnapshot('CONTINUOUS_LABELS');
    expect(CONTINUOUS_VARIABLES).toMatchSnapshot('CONTINUOUS_VARIABLES');
    expect(ASSET_TEMPLATE_VARIABLES).toMatchSnapshot('ASSET_TEMPLATE_VARIABLES');
  });

  test('默认模板与输出约定', () => {
    expect(PROMPT_DEFINITIONS).toMatchSnapshot('PROMPT_DEFINITIONS');
    expect(continuousDefaults()).toMatchSnapshot('continuousDefaults');
    expect(BUILTIN_ASSET_TEMPLATES).toMatchSnapshot('BUILTIN_ASSET_TEMPLATES');
    expect({
      design: assetStageOutputRequirements('design'),
      imagePrompt: assetStageOutputRequirements('imagePrompt'),
    }).toMatchSnapshot('assetStageOutputRequirements');
    expect(
      Object.fromEntries(
        [...PROMPT_KEYS, ...CONTINUOUS_OPERATIONS].map((operation) => [
          operation,
          outputRequirements(operation),
        ]),
      ),
    ).toMatchSnapshot('outputRequirements');
  });

  test('变量清单与环节名称查询', () => {
    expect(
      Object.fromEntries(
        ALL_OPERATIONS.map((operation) => [operation, promptVariables(operation)]),
      ),
    ).toMatchSnapshot('promptVariables');
    expect(
      Object.fromEntries(
        [...ALL_OPERATIONS, 'unknown', '自定义环节'].map((operation) => [
          operation,
          promptOperationLabel(operation),
        ]),
      ),
    ).toMatchSnapshot('promptOperationLabel');
  });
});

describe('占位符说明', () => {
  test('各环节编辑器上下文', () => {
    const contexts = Object.fromEntries(
      ALL_OPERATIONS.map((operation) => {
        const assetType = operation.startsWith('asset:')
          ? (operation.split(':')[1] as 'character' | 'scene' | 'prop')
          : undefined;
        const context = buildTemplateEditorContext(operation, { assetType });
        return [operation, { allowed: context.allowedVariables, descriptors: context.descriptors }];
      }),
    );
    expect(contexts).toMatchSnapshot('buildTemplateEditorContext');
  });

  test('带生成类型与当前值的上下文', () => {
    const currentValues = buildPromptExampleValues('continuous:first', { generationMode: 'I2VA' });
    const context = buildTemplateEditorContext('continuous:first', {
      generationMode: 'I2VA',
      currentValues,
    });
    expect(context.descriptors).toMatchSnapshot('continuous-first-I2VA');
  });

  test('片段编辑器上下文', () => {
    const context = buildFragmentEditorContext();
    expect({
      allowed: context.allowedVariables,
      descriptors: context.descriptors,
    }).toMatchSnapshot('buildFragmentEditorContext');
  });
});

describe('实际请求', () => {
  test('分镜与工具环节使用代码默认值', () => {
    const service = new PromptTemplateService();
    const requests = Object.fromEntries(
      PROMPT_KEYS.map((key) => [key, service.request(key, buildPromptExampleValues(key))]),
    );
    expect(requests).toMatchSnapshot('PromptTemplateService.request');
  });

  test('持续镜头环节', () => {
    const projects = new ProjectService(db);
    const project = projects.create({ name: 'P' });
    const video = projects.createVideo({
      projectId: project.id,
      title: 'C',
      productionMode: 'continuous',
    });
    const requests = Object.fromEntries(
      CONTINUOUS_OPERATIONS.map((operation) => {
        const request = resolveVideoRequest(db, {
          videoId: video.id,
          operation,
          values: buildPromptExampleValues(operation),
        });
        return [operation, { messages: request.messages, template: request.template }];
      }),
    );
    expect(requests).toMatchSnapshot('resolveVideoRequest');
  });

  test('资产内置模板示例预览', () => {
    const service = new AssetTemplateService(db);
    const previews = Object.fromEntries(
      BUILTIN_ASSET_TEMPLATES.map((template) => [
        template.id,
        service.preview({
          mode: 'example',
          assetType: template.assetType,
          stage: template.stage,
          systemPrompt: template.systemPrompt,
          taskPrompt: template.taskPrompt,
        }).messages,
      ]),
    );
    expect(previews).toMatchSnapshot('AssetTemplateService.preview');
  });
});

describe('模板来源规则', () => {
  const custom = { systemPrompt: '全局自定义：{{project_name}}', taskPrompt: '{{brief}}' };

  test('旧版全局模板记录不再被读取，环节使用内置文件', () => {
    db.put('preference', 'llm-template:workflowBinding', custom, 0);
    db.put('preference', 'llm-template:script', custom, 0);
    const service = new PromptTemplateService(db);
    expect(service.get('script').systemPrompt).toBe(
      PROMPT_DEFINITIONS.script.defaults.systemPrompt,
    );
    expect(service.get('script').customized).toBe(false);
    expect(service.get('workflowBinding').systemPrompt).toBe(
      PROMPT_DEFINITIONS.workflowBinding.defaults.systemPrompt,
    );
  });

  test('有视频副本时读副本，否则读内置文件', () => {
    const projects = new ProjectService(db);
    const project = projects.create({ name: 'P' });
    const video = projects.createVideo({ projectId: project.id, title: 'S' });
    const service = new PromptTemplateService(db);
    expect(service.forVideo(video.id).get('script').systemPrompt).toBe(
      PROMPT_DEFINITIONS.script.defaults.systemPrompt,
    );
    const presets = new PromptPresetService(db);
    const config = presets.initializeVideo(video.id);
    presets.saveOperation({
      videoId: video.id,
      operation: 'script',
      systemPrompt: '视频副本',
      taskPrompt: '{{brief}}',
      expectedRevision: config.revision,
    });
    expect(service.forVideo(video.id).get('script').systemPrompt).toBe('视频副本');
    expect(service.forVideo(video.id).get('script').customized).toBe(true);
  });

  test('视频副本缺少的环节补内置内容', () => {
    const projects = new ProjectService(db);
    const project = projects.create({ name: 'P' });
    const storyboardVideo = projects.createVideo({ projectId: project.id, title: 'S' });
    const continuousVideo = projects.createVideo({
      projectId: project.id,
      title: 'C',
      productionMode: 'continuous',
    });
    const presets = new PromptPresetService(db);
    const storyboardConfig = presets.initializeVideo(storyboardVideo.id);
    const continuousConfig = presets.initializeVideo(continuousVideo.id);
    // 模拟早期版本保存的副本：缺少后来新增的环节。
    const storyboardOperations = { ...storyboardConfig.bundle.operations };
    delete storyboardOperations.storyboardImage;
    delete storyboardOperations.promptGeneration;
    db.put(
      'video_prompt_config',
      storyboardConfig.id,
      {
        ...storyboardConfig,
        bundle: { ...storyboardConfig.bundle, operations: storyboardOperations },
      },
      storyboardConfig.revision,
      storyboardVideo.id,
    );
    const continuousOperations = { ...continuousConfig.bundle.operations };
    delete continuousOperations['continuous:plan'];
    db.put(
      'video_prompt_config',
      continuousConfig.id,
      {
        ...continuousConfig,
        bundle: { ...continuousConfig.bundle, operations: continuousOperations },
      },
      continuousConfig.revision,
      continuousVideo.id,
    );
    const storyboardBundle = presets.getVideo(storyboardVideo.id).bundle;
    expect(storyboardBundle.operations.storyboardImage).toEqual(
      PROMPT_DEFINITIONS.storyboardImage.defaults,
    );
    expect(storyboardBundle.operations.promptGeneration).toEqual(
      PROMPT_DEFINITIONS.promptGeneration.defaults,
    );
    expect(presets.getVideo(continuousVideo.id).bundle.operations['continuous:plan']).toEqual(
      continuousDefaults()['continuous:plan'],
    );
  });
});
