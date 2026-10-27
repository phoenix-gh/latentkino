import { expect, test, vi } from 'vitest';
import type { Asset } from '../../src/shared/domain';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { SettingsService } from '../../src/features/settings/service';
import { PromptPresetService } from '../../src/features/prompts/preset-service';

test.each(['api', 'unconfigured'] as const)(
  'start-image prompts use the current video copy without a workflow: %s',
  async (source) =>
    withContinuousFixture(async (fixture) => {
      const settings = new SettingsService(fixture.db, fixture.root, {
        get: () => '',
        set: () => {},
      });
      const provider = settings.saveProvider({
        name: 'Authoring',
        baseUrl: 'https://example.test/v1',
        enabled: true,
        headers: [],
        models: [
          { id: 'writer', name: 'Writer', model: 'writer', kind: 'text', timeoutMs: 3000 },
          { id: 'artist', name: 'Artist', model: 'artist', kind: 'image', timeoutMs: 3000 },
        ],
      });
      if (source === 'api') {
        settings.setImageGenerationDefaults({
          source: 'openai',
          modelRef: { providerId: provider.id, modelId: 'artist' },
        });
      }
      const presets = new PromptPresetService(fixture.db);
      const original = presets.getVideo(fixture.video.id);
      presets.saveOperation({
        videoId: fixture.video.id,
        operation: 'continuous:image',
        expectedRevision: original.revision,
        systemPrompt: '当前视频图片规范：保持单一构图。\n{{output_requirements}}',
        taskPrompt: '画面：{{creative}}\n工作流限制：{{workflow_limits}}',
      });
      const llm = new LlmClient();
      const generate = vi.spyOn(llm, 'generate').mockResolvedValue(
        JSON.stringify({
          zh: '清晨小路的起始构图',
          en: 'A still opening frame of a path at dawn.',
        }),
      );
      const authoring = new ContinuousAuthoringService(
        fixture.db,
        fixture.projects,
        settings,
        llm,
        fixture.assets,
        presets,
      );
      const input = {
        videoId: fixture.video.id,
        operation: 'continuous:image' as const,
        workflowId: 'removed-image-workflow',
      };

      const preview = await authoring.preview(input);

      expect(preview.messages[0].content).toContain('当前视频图片规范：保持单一构图。');
      expect(preview.messages[1].content).toContain('工作流限制：null');
      expect(preview.template).toMatchObject({ source: 'video', customized: true });
      const result = await authoring.generate(input);
      expect(result.applied).toBe(true);
      expect(generate.mock.calls[0][2]).toEqual(preview.messages);
      const workspace = fixture.projects.workspace(fixture.video.id);
      const asset = fixture.db.require<Asset>('asset', workspace.video.continuous!.initialAssetId!);
      expect(asset).toMatchObject({
        type: 'frame',
        prompt: 'A still opening frame of a path at dawn.',
      });
      expect(fixture.db.list('job')).toHaveLength(0);
      generate.mockRestore();
    }),
);

test('an API image prompt preview uses an unsaved template draft without changing the video copy', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const presets = new PromptPresetService(fixture.db);
    const config = presets.getVideo(fixture.video.id);
    const authoring = new ContinuousAuthoringService(
      fixture.db,
      fixture.projects,
      settings,
      new LlmClient(),
      fixture.assets,
      presets,
    );
    const preview = await authoring.preview({
      videoId: fixture.video.id,
      operation: 'continuous:image',
      templateOverride: {
        systemPrompt: '仅本次预览：锁定起始构图。\n{{output_requirements}}',
        taskPrompt: '{{creative}}',
      },
    });

    expect(preview.messages[0].content).toContain('仅本次预览：锁定起始构图。');
    expect(presets.getVideo(fixture.video.id)).toEqual(config);
  }));
