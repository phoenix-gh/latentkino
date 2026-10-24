import { test, expect } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';

test('video settings persist a style snapshot and unrelated saves preserve it', async () =>
  withContinuousFixture(async (f) => {
    const visualStyle = { mode: 'custom', name: '毛毡', prompt: '羊毛毡纤维、真实柔光。' };
    const saved = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      visualStyle,
    } as any);
    expect(saved).toMatchObject({ visualStyle });
    const next = f.projects.saveGenerationSettings({
      videoId: saved.id,
      expectedRevision: saved.revision,
      promptProfileId: 'h3',
    });
    expect(next).toMatchObject({ visualStyle });
    const sibling = f.projects.createVideo({ projectId: f.project.id, title: 'Other' });
    expect(sibling).not.toHaveProperty('visualStyle');
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: saved.id,
        expectedRevision: saved.revision,
        visualStyle: { mode: 'none' },
      } as any),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
  }));

test('invalid style and locked ratio changes never partially save', async () =>
  withContinuousFixture(async (f) => {
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: f.video.id,
        expectedRevision: f.video.revision,
        visualStyle: { mode: 'custom', name: 'x', prompt: '  ' },
      } as any),
    ).toThrow();
    expect(f.projects.workspace(f.video.id).video.revision).toBe(f.video.revision);
    f.projects.save({ ...f.project, ratioLocked: true });
    const before = f.projects.workspace(f.video.id).video;
    expect(() =>
      f.projects.saveGenerationSettings({
        videoId: before.id,
        expectedRevision: before.revision,
        aspectRatio: '1:1',
        visualStyle: { mode: 'none' },
      } as any),
    ).toThrow(expect.objectContaining({ code: 'RATIO_LOCKED' }));
    expect(f.projects.workspace(before.id).video).toEqual(before);
  }));

test('presets are persistent, revision guarded and deletions preserve applied copies', async () =>
  withContinuousFixture(async (f) => {
    const { StylePresetService } = await import('../../src/features/styles/service');
    const { resolveVisualStyle } = await import('../../src/shared/visual-style');
    const styles = new StylePresetService(f.db),
      baseline = styles.list(),
      preset = styles.save({ name: ' 毛毡 ', prompt: ' 纤维表面，柔光。 ' });
    expect(preset).toMatchObject({ name: '毛毡', prompt: '纤维表面，柔光。', revision: 1 });
    expect(new StylePresetService(f.db).list()).toEqual([...baseline, preset]);
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    expect(settings.list().stylePresets).toEqual([...baseline, preset]);
    const video = f.projects.saveGenerationSettings({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      visualStyle: {
        mode: 'custom',
        name: preset.name,
        prompt: preset.prompt,
        presetId: preset.id,
        presetRevision: preset.revision,
      },
    });
    const updated = styles.save({
      id: preset.id,
      expectedRevision: preset.revision,
      name: '黏土',
      prompt: '黏土纹理。',
    });
    expect(() =>
      styles.save({
        id: preset.id,
        expectedRevision: preset.revision,
        name: 'stale',
        prompt: 'stale',
      }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(() => styles.remove({ id: preset.id, expectedRevision: preset.revision })).toThrow(
      expect.objectContaining({ code: 'REVISION_CONFLICT' }),
    );
    styles.remove({ id: updated.id, expectedRevision: updated.revision });
    expect(styles.list()).toEqual(baseline);
    expect(resolveVisualStyle(f.projects.workspace(video.id).video, f.project)).toBe(preset.prompt);
    expect(() =>
      styles.save({
        id: updated.id,
        expectedRevision: updated.revision + 1,
        name: '恢复',
        prompt: 'x',
      }),
    ).toThrow();
    expect(() => styles.save({ name: ' ', prompt: 'x' })).toThrow();
    expect(() => styles.save({ name: 'x', prompt: ' ' })).toThrow();
    const project = { ...f.project, style: '项目水墨' };
    expect(resolveVisualStyle(f.video, project)).toBe('项目水墨');
    const inherited = f.projects.saveGenerationSettings({
      videoId: video.id,
      expectedRevision: video.revision,
      visualStyle: { mode: 'inherit' },
    });
    expect(resolveVisualStyle(inherited, project)).toBe('项目水墨');
    const none = f.projects.saveGenerationSettings({
      videoId: video.id,
      expectedRevision: inherited.revision,
      visualStyle: { mode: 'none' },
    });
    expect(resolveVisualStyle(none, project)).toBe('');
  }));

test('the Pixar starter preset is added once and respects later edits and deletion', async () =>
  withContinuousFixture(async (f) => {
    const { StylePresetService } = await import('../../src/features/styles/service');
    const styles = new StylePresetService(f.db),
      preset = styles.list().find((p) => p.name === '皮克斯风格');
    expect(preset).toBeDefined();
    expect(preset!.prompt).toContain('次表面散射');
    expect(new StylePresetService(f.db).list()).toEqual(styles.list());
    const edited = styles.save({
      id: preset!.id,
      expectedRevision: preset!.revision,
      name: '我的皮克斯风格',
      prompt: '保留我的微调描述',
    });
    expect(new StylePresetService(f.db).list()).toContainEqual(edited);
    styles.remove({ id: edited.id, expectedRevision: edited.revision });
    expect(new StylePresetService(f.db).list().some((p) => p.id === edited.id)).toBe(false);
  }));
