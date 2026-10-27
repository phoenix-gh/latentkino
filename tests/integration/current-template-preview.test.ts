import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import type { LlmClient } from '../../src/features/authoring/llm-client';
import { ContinuousAuthoringService } from '../../src/features/continuous/authoring';

test('ordinary video preview renders the current video and unsaved template without changing stored content', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = new AuthoringService(
      fixture.db,
      fixture.projects,
      new SettingsService(fixture.db, fixture.root, { get: () => '', set: () => {} }),
      {} as LlmClient,
    );
    const preview = authoring.previewTemplate({
      videoId: fixture.video.id,
      operation: 'script',
      templateOverride: { systemPrompt: '{{project_name}}', taskPrompt: '{{brief}}' },
    });
    expect(preview.messages[0].content).toBe('P');
    expect(preview.messages[1].content).toBe('向前移动');
    expect(fixture.db.require<typeof fixture.video>('video', fixture.video.id).revision).toBe(
      fixture.video.revision,
    );
  }));

test('current continuous values remain readable while the template has an unfinished placeholder', async () =>
  withContinuousFixture(async (fixture) => {
    const authoring = new ContinuousAuthoringService(
      fixture.db,
      fixture.projects,
      new SettingsService(fixture.db, fixture.root, { get: () => '', set: () => {} }),
      {} as LlmClient,
      fixture.assets,
    );
    const context = authoring.templateContext({
      videoId: fixture.video.id,
      operation: 'continuous:idea',
      templateOverride: { systemPrompt: '{{', taskPrompt: '' },
    });
    expect(context.currentValues.creative).toBe('向前移动');
  }));
