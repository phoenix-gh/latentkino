import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import {
  selectImageGenerationTarget,
  resolveApiImageSize,
} from '../../src/shared/image-generation';

test('image defaults preserve legacy project bindings and keep image models out of text selection', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Mixed service',
      baseUrl: 'https://example.test/v1',
      headers: [],
      enabled: true,
      models: [
        { id: 'writer', name: 'Writer', model: 'text-model', timeoutMs: 30000 },
        { id: 'artist', name: 'Artist', model: 'image-model', timeoutMs: 600000, kind: 'image' },
      ],
    });
    const target = {
      source: 'openai' as const,
      modelRef: { providerId: provider.id, modelId: 'artist' },
    };
    expect(settings.setImageGenerationDefaults(target)).toEqual(target);
    expect(settings.list().imageGenerationDefaults).toEqual(target);
    expect(settings.resolveModel().model.id).toBe('writer');
    expect(() => settings.setDefaultModel(target.modelRef)).toThrow(
      expect.objectContaining({ code: 'MODEL_NOT_FOUND' }),
    );
    expect(() => settings.resolveModel(target.modelRef)).toThrow(
      expect.objectContaining({ code: 'MODEL_UNAVAILABLE' }),
    );
    expect(settings.resolveImageGeneration(fixture.project).source).toBe('openai');
    expect(selectImageGenerationTarget({ imageWorkflowId: 'legacy' }, settings.list())).toEqual({
      source: 'workflow',
      workflowId: 'legacy',
    });
    expect(
      selectImageGenerationTarget(
        { imageWorkflowId: 'legacy', imageGeneration: target },
        settings.list(),
      ),
    ).toEqual(target);
    expect(resolveApiImageSize(provider.models[1], { width: 1920, height: 1080 })).toBe(
      '1536x1024',
    );
    expect(resolveApiImageSize(provider.models[1], { width: 1080, height: 1920 })).toBe(
      '1024x1536',
    );
    expect(() =>
      resolveApiImageSize(provider.models[1], { width: 1920, height: 1080 }, '1920x1080'),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_SIZE' }));
  }));

test('image configuration validates source capabilities before changing the saved default', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: 'Text only',
      baseUrl: 'https://example.test/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'text', name: 'Text', model: 'text', timeoutMs: 30000 }],
    });
    expect(() =>
      settings.setImageGenerationDefaults({
        source: 'openai',
        modelRef: { providerId: provider.id, modelId: 'text' },
      }),
    ).toThrow(expect.objectContaining({ code: 'IMAGE_MODEL_UNAVAILABLE' }));
    expect(settings.list().imageGenerationDefaults).toBeUndefined();
    expect(() =>
      settings.saveProvider({
        ...provider,
        models: [{ ...provider.models[0], kind: 'image', imageOptions: { sizes: ['bad-size'] } }],
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_IMAGE_SIZE' }));
    expect(() =>
      fixture.projects.save({
        ...fixture.project,
        imageGeneration: {
          source: 'openai',
          modelRef: { providerId: provider.id, modelId: 'text' },
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'IMAGE_MODEL_UNAVAILABLE' }));
    const reloaded = fixture.projects.list().find((project) => project.id === fixture.project.id)!;
    expect(reloaded.imageGeneration).toBeUndefined();
  }));
