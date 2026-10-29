import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('重启后恢复剪辑片段和播放位置', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const first = fixture.projects.workspace(fixture.video.id).segments[0];
    const second = fixture.projects.newSegment(fixture.video.id, 1, '第二个片段', 1, '第二段');
    const path = await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false });
    const firstResult = await seedResult(fixture, first.id, path);
    const secondResult = await seedResult(fixture, second.id, path);
    fixture.db.put(
      'segment',
      first.id,
      {
        ...first,
        title: '第一个片段',
        adoptedResultId: firstResult.id,
        adoptedSelection: { resultId: firstResult.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      first.revision,
    );
    fixture.db.put(
      'segment',
      second.id,
      {
        ...second,
        adoptedResultId: secondResult.id,
        adoptedSelection: { resultId: secondResult.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      second.revision,
    );
    let app = await launchDesktop(fixture.root);
    try {
      let page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const target = page.getByRole('button', { name: '选择剪辑片段：第二个片段' });
      await target.focus();
      await target.press('Enter');
      await expect(target).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: '下一帧' }).click();
      const savedTime = await page.evaluate(
        (videoId) => localStorage.getItem(`editing-position:${videoId}`),
        fixture.video.id,
      );
      expect(Number(savedTime)).toBeGreaterThan(1);
      const displayedTime = await page.locator('.edit-time').innerText();
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await app.close();
      app = await launchDesktop(fixture.root);
      page = await app.firstWindow();
      await expect(page.getByRole('button', { name: '选择剪辑片段：第二个片段' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.locator('.edit-time')).toHaveText(displayedTime);
      await expect
        .poll(() =>
          page.evaluate(
            (videoId) => localStorage.getItem(`editing-position:${videoId}`),
            fixture.video.id,
          ),
        )
        .toBe(savedTime);
    } finally {
      await app.close();
    }
  }));
