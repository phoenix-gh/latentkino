import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';
import type { StudioDb } from '../../src/storage/database';

function configureModeSpecificModels(db: StudioDb, includeContinuation = true) {
  db.put('provider', 'planning-provider', {
    name: '分方式视频提供商',
    baseUrl: 'http://127.0.0.1:1/v1',
    headers: [],
    enabled: true,
    models: [
      { id: 'text', name: '文字模型', model: 'text', timeoutMs: 1000 },
      {
        id: 'first',
        name: '首段模型',
        model: 'first',
        capabilities: ['video'],
        timeoutMs: 1000,
        videoOptions: { modes: ['T2VA'], durationOptions: [4] },
      },
      {
        id: 'continuation',
        name: '续接模型',
        model: 'continuation',
        capabilities: ['video'],
        timeoutMs: 1000,
        videoOptions: { modes: ['I2VA'], durationOptions: [8] },
      },
    ],
  });
  db.put('preference', 'generation-defaults', {
    value: {
      videoGenerationByMode: {
        T2VA: { source: 'openai', modelRef: { providerId: 'planning-provider', modelId: 'first' } },
        ...(includeContinuation
          ? {
              I2VA: {
                source: 'openai',
                modelRef: { providerId: 'planning-provider', modelId: 'continuation' },
              },
            }
          : {}),
      },
    },
  });
}

test('continuous planning reads duration limits from a provider video model without a workflow', async () => {
  await withContinuousFixture(async (fixture) => {
    fixture.db.put('provider', 'provider', {
      name: '视频提供商',
      baseUrl: 'http://127.0.0.1:1/v1',
      headers: [],
      enabled: true,
      models: [
        { id: 'text', name: '文字模型', model: 'text', timeoutMs: 1000 },
        {
          id: 'video',
          name: '视频模型',
          model: 'video',
          capabilities: ['video'],
          timeoutMs: 1000,
          videoOptions: { modes: ['T2VA', 'I2VA'], durationOptions: [4, 8], sizes: ['1280x720'] },
        },
      ],
    });
    fixture.db.put('preference', 'generation-defaults', {
      value: {
        videoGeneration: {
          source: 'openai',
          modelRef: { providerId: 'provider', modelId: 'video' },
        },
      },
    });
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const author = new ContinuousAuthoringService(
      fixture.db,
      fixture.projects,
      settings,
      {
        generate: async () =>
          JSON.stringify({ segments: [{ title: '第一段', description: '向前移动', seconds: 8 }] }),
      } as any,
      fixture.assets,
    );
    const preview = await author.preview({
      videoId: fixture.video.id,
      operation: 'continuous:plan',
    });
    const body = JSON.stringify(preview.messages);
    expect(body).toContain('durationOptions');
    expect(body).toContain('[4,8]');
    const result = await author.generate({
      videoId: fixture.video.id,
      operation: 'continuous:plan',
    });
    expect(result.applied).toBe(true);
    expect(fixture.projects.workspace(fixture.video.id).segments[0].plannedSeconds).toBe(8);
  });
});

test('continuous planning rejects incompatible continuation durations without changing the original plan', async () => {
  await withContinuousFixture(async (fixture) => {
    configureModeSpecificModels(fixture.db);
    const before = fixture.projects.workspace(fixture.video.id);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const author = new ContinuousAuthoringService(
      fixture.db,
      fixture.projects,
      settings,
      {
        generate: async () =>
          JSON.stringify({
            segments: [
              { title: '首段', description: '向前移动', seconds: 4 },
              { title: '续接', description: '继续移动', seconds: 4 },
            ],
          }),
      } as any,
      fixture.assets,
    );
    await expect(
      author.generate({ videoId: fixture.video.id, operation: 'continuous:plan' }),
    ).rejects.toMatchObject({ code: 'INVALID_PLAN' });
    const after = fixture.projects.workspace(fixture.video.id);
    expect(after.segments).toEqual(before.segments);
    expect(after.video).toEqual(before.video);
  });
});

test('continuous planning exposes both mode limits and saves a valid first-plus-continuation plan', async () => {
  await withContinuousFixture(async (fixture) => {
    configureModeSpecificModels(fixture.db);
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const author = new ContinuousAuthoringService(
      fixture.db,
      fixture.projects,
      settings,
      {
        generate: async () =>
          JSON.stringify({
            segments: [
              { title: '首段', description: '向前移动', seconds: 4 },
              { title: '续接', description: '继续移动', seconds: 8 },
            ],
          }),
      } as any,
      fixture.assets,
    );
    const input = { videoId: fixture.video.id, operation: 'continuous:plan' as const };
    const preview = await author.preview(input);
    const context = JSON.parse(String(preview.messages.at(-1)?.content));
    expect(context.workflow_limits.durationOptions).toEqual([4]);
    expect(context.continuation_workflow_limits.durationOptions).toEqual([8]);
    expect((await author.generate(input)).applied).toBe(true);
    expect(
      fixture.projects
        .workspace(fixture.video.id)
        .segments.map((segment) => [segment.generationMode, segment.plannedSeconds]),
    ).toEqual([
      ['T2VA', 4],
      ['I2VA', 8],
    ]);
  });
});

test.each(['provider', 'workflow'] as const)(
  'a missing continuation target rejects only multi-part plans and retains the previous single part (%s)',
  async (source) => {
    await withContinuousFixture(async (fixture) => {
      configureModeSpecificModels(fixture.db, false);
      if (source === 'workflow') {
        fixture.db.put('workflow', 'first-only', {
          name: '仅文生首段工作流',
          enabled: true,
          outputType: 'video',
          modes: ['T2VA'],
          minSeconds: 4,
          maxSeconds: 4,
          durationOptions: [4],
          maxReferences: 0,
        });
        const defaults = fixture.db.get<{ value: unknown }>('preference', 'generation-defaults')!;
        fixture.db.put(
          'preference',
          defaults.id,
          { value: { videoWorkflowId: 'first-only' } },
          defaults.revision,
        );
      }
      let segments = [{ title: '首段', description: '向前移动', seconds: 4 }];
      const settings = new SettingsService(fixture.db, fixture.root, {
        get: () => '',
        set: () => {},
      });
      const author = new ContinuousAuthoringService(
        fixture.db,
        fixture.projects,
        settings,
        {
          generate: async () => JSON.stringify({ segments }),
        } as any,
        fixture.assets,
      );
      const input = { videoId: fixture.video.id, operation: 'continuous:plan' as const };
      expect((await author.generate(input)).applied).toBe(true);
      const before = fixture.projects.workspace(fixture.video.id);
      segments = [...segments, { title: '续接', description: '继续移动', seconds: 4 }];
      await expect(author.generate(input)).rejects.toMatchObject({ code: 'INVALID_PLAN' });
      const after = fixture.projects.workspace(fixture.video.id);
      expect(after.segments).toEqual(before.segments);
      expect(after.video).toEqual(before.video);
    });
  },
);
