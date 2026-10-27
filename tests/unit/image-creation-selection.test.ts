import { expect, test } from 'vitest';
import { resolveInitialAssetPrompt } from '../../src/features/assets/image-creation-selection';
import { DEFAULT_SPEC, type Provider, type Settings } from '../../src/shared/domain';
import {
  resolveInitialImageConnection,
  resolveInitialImageContent,
  type ImageCreationDraft,
} from '../../src/features/assets/image-creation-selection';

test('an older image draft keeps its legacy prompt format when the source asset later becomes complete', () => {
  expect(
    resolveInitialAssetPrompt(
      { prompt: '旧主体描述' },
      { prompt: '新完整头像', promptFormat: 'complete' },
    ),
  ).toEqual({ prompt: '旧主体描述', promptFormat: 'legacy-body' });
  expect(resolveInitialAssetPrompt({}, { prompt: '新完整头像', promptFormat: 'complete' })).toEqual(
    { prompt: '新完整头像', promptFormat: 'complete' },
  );
});
function fixture() {
  const originalProvider: Provider = {
    id: 'original-provider',
    revision: 1,
    createdAt: '',
    updatedAt: '',
    name: 'Original',
    baseUrl: 'https://original.test/v1',
    apiKey: '',
    headers: [],
    enabled: true,
    models: [
      {
        id: 'saved-image',
        name: 'Saved image',
        model: 'original-image',
        kind: 'image',
        timeoutMs: 3000,
      },
    ],
  };
  const defaultProvider: Provider = {
    ...originalProvider,
    id: 'new-default-provider',
    name: 'New default',
    models: [
      {
        id: 'default-image',
        name: 'Default image',
        model: 'different-paid-image',
        kind: 'image',
        timeoutMs: 3000,
      },
    ],
  };
  const settings: Pick<Settings, 'providers' | 'workflows' | 'imageGenerationDefaults'> = {
    providers: [originalProvider, defaultProvider],
    workflows: [],
    imageGenerationDefaults: {
      source: 'openai',
      modelRef: { providerId: defaultProvider.id, modelId: 'default-image' },
    },
  };
  const draft: ImageCreationDraft = {
    source: 'openai',
    providerId: originalProvider.id,
    modelId: 'saved-image',
    model: 'original-image',
    manualApi: false,
  };
  return { settings, draft, originalProvider };
}

test.each(['removed', 'disabled', 'text-only'] as const)(
  'an unavailable configured draft cannot switch to a different paid default: %s',
  (reason) => {
    const { settings, draft, originalProvider } = fixture();
    if (reason === 'removed') originalProvider.models = [];
    if (reason === 'disabled') originalProvider.enabled = false;
    if (reason === 'text-only') originalProvider.models[0].kind = 'text';

    const connection = resolveInitialImageConnection(
      { defaultSpec: DEFAULT_SPEC },
      settings,
      draft,
    );

    expect(connection).toMatchObject({
      source: 'openai',
      providerId: 'original-provider',
      modelId: 'saved-image',
      model: '',
      manualApi: false,
    });
  },
);

test('an available configured draft keeps its provider and model after the global default changes', () => {
  const { settings, draft } = fixture();
  const connection = resolveInitialImageConnection({ defaultSpec: DEFAULT_SPEC }, settings, draft);
  expect(connection).toMatchObject({
    source: 'openai',
    providerId: 'original-provider',
    modelId: 'saved-image',
    model: 'original-image',
    manualApi: false,
  });
});

test('a legacy hand-written draft remains manual while a new session uses the current default', () => {
  const { settings } = fixture();
  const manual = resolveInitialImageConnection({ defaultSpec: DEFAULT_SPEC }, settings, {
    source: 'openai',
    providerId: 'legacy-provider',
    model: 'custom-image',
  });
  expect(manual).toMatchObject({
    source: 'openai',
    providerId: 'legacy-provider',
    modelId: '',
    model: 'custom-image',
    manualApi: true,
  });
  const fresh = resolveInitialImageConnection({ defaultSpec: DEFAULT_SPEC }, settings, {});
  expect(fresh).toMatchObject({
    source: 'openai',
    providerId: 'new-default-provider',
    modelId: 'default-image',
    model: 'different-paid-image',
    manualApi: false,
    size: '1536x1024',
  });
});

test('old image text becomes the initial picture description without losing its submitted format', () => {
  expect(resolveInitialImageContent({ prompt: '旧的画面描述' })).toMatchObject({
    brief: '',
    design: '旧的画面描述',
    finalPrompt: '旧的画面描述',
    promptFormat: 'legacy-body',
  });
  expect(
    resolveInitialImageContent({
      brief: '简单描述',
      design: '可编辑画面描述',
      finalPrompt: '保存过的完整提示词',
      finalPromptFormat: 'complete',
      prompt: '更旧的主体描述',
    }),
  ).toMatchObject({
    brief: '简单描述',
    design: '可编辑画面描述',
    finalPrompt: '保存过的完整提示词',
    promptFormat: 'complete',
  });
});

test('an existing asset is initialized from its database content instead of older local creation text', () => {
  const content = resolveInitialImageContent(
    { brief: '旧简介', design: '旧描述', prompt: '旧提示词', promptFormat: 'legacy-body' },
    {
      type: 'character',
      brief: '数据库简介',
      design: '数据库描述',
      prompt: '数据库完整提示词',
      promptFormat: 'complete',
      templateSelections: { design: 'selected-design' },
    },
  );
  expect(content).toMatchObject({
    brief: '数据库简介',
    design: '数据库描述',
    finalPrompt: '数据库完整提示词',
    promptFormat: 'complete',
    templateSelections: { design: 'selected-design' },
  });
});

test('asset editing cannot replace an old manual API connection with a paid configured default', () => {
  const { settings } = fixture();
  const connection = resolveInitialImageConnection(
    { defaultSpec: DEFAULT_SPEC },
    settings,
    { source: 'openai', providerId: 'old-service', model: 'old-manual-model', manualApi: true },
    false,
  );
  expect(connection).toMatchObject({
    source: 'openai',
    providerId: 'old-service',
    modelId: '',
    model: 'old-manual-model',
    manualApi: false,
  });
});

test('a saved unsupported size stays visible until the user explicitly chooses another size', () => {
  const { settings, draft } = fixture();
  const connection = resolveInitialImageConnection({ defaultSpec: DEFAULT_SPEC }, settings, {
    ...draft,
    size: 'unsupported-size',
  });
  expect(connection.size).toBe('unsupported-size');
});
