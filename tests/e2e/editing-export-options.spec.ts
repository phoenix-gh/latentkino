import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';

test('更多导出：保存 SRT、取消保存、导出无字幕版，保留字幕轨', async () =>
  withContinuousFixture(async (fixture) => {
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const result = await seedResult(
      fixture,
      segment.id,
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
    );
    fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        adoptedResultId: result.id,
        adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    editor.save({
      ...editor.get(fixture.video.id).document,
      subtitles: [{ id: 'subtitle', startUs: 0, endUs: 500000, text: 'Hello world!' }],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const subtitlePath = join(fixture.root, 'subtitles.srt');
      await queueSaveDialog(app, { path: subtitlePath });
      await page.getByRole('button', { name: '更多导出', exact: true }).click();
      await page.getByRole('menuitem', { name: '导出字幕（SRT）', exact: true }).click();
      await expect.poll(() => existsSync(subtitlePath)).toBe(true);
      expect(readFileSync(subtitlePath, 'utf8')).toContain(
        '00:00:00,000 --> 00:00:00,500\nHello world!',
      );
      await expect(page.getByText('字幕已导出。', { exact: true })).toBeVisible();
      await queueSaveDialog(app, { canceled: true });
      await page.getByRole('button', { name: '更多导出', exact: true }).click();
      await page.getByRole('menuitem', { name: '导出字幕（SRT）', exact: true }).click();
      await expect(page.getByRole('button', { name: '更多导出', exact: true })).toBeEnabled();
      const videoPath = join(fixture.root, 'no-subtitles.mp4');
      await queueSaveDialog(app, { path: videoPath });
      await page.getByRole('button', { name: '更多导出', exact: true }).click();
      await page.getByRole('menuitem', { name: '导出无字幕版', exact: true }).click();
      await expect.poll(() => existsSync(videoPath), { timeout: 30000 }).toBe(true);
      const state = await page.evaluate(async (videoId) => {
        const response = await window.studio.editing.get({ videoId });
        if (!response.ok) throw new Error(response.error.message);
        return response.value;
      }, fixture.video.id);
      expect(state.document.subtitles).toHaveLength(1);
      expect(state.outputs.at(-1)?.includeSubtitles).toBe(false);
      await expect(page.getByRole('button', { name: '导出成片', exact: true })).toBeEnabled();
    } finally {
      await app.close();
    }
  }));
