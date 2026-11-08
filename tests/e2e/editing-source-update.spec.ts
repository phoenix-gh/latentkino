import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { join } from 'node:path';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';

test('生成段落有更新时，时间轴工具栏出现“更新视频轨”，不在编辑区插入提示条', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    // 先建好剪辑工程，再改动段落，模拟剪辑之后又重新生成或增加了段落。
    new EditingService(f.db, f.projects, f.assets.media, () => {}).get(f.video.id);
    f.projects.newSegment(f.video.id, 1, '后来增加的段落', 1);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const update = page.getByRole('button', { name: '更新视频轨', exact: true });
      await expect(update).toBeVisible();
      await expect(update).toHaveAttribute('title', /生成段落有更新/);
      await expect(page.getByText('生成段落有更新，已有剪辑已保留。')).toHaveCount(0);
      await expect(page.locator('.edit-timeline-toolbar')).toContainText('更新视频轨');

      await update.click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await expect(update).toHaveCount(0);
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');
    } finally {
      await app.close();
    }
  }));

test('素材栏双击视频：插到时间轴上选中的片段之后，并选中新片段', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const clips = page.locator('.edit-timeline-clip.video');
      await expect(clips).toHaveCount(1);
      const card = page.getByRole('button', { name: '预览素材：开场 · 第 1 版' });

      // 选中第一个片段后双击素材：新片段排在第一个之后，并成为选中片段。
      await clips.first().press('Enter');
      await card.dblclick();
      await expect(clips).toHaveCount(2);
      await expect(clips.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator('.workbench-heading')).toContainText('00:02.00');

      // 再选回第一个片段双击：插在第一、第二个之间。
      await clips.first().press('Enter');
      await card.dblclick();
      await expect(clips).toHaveCount(3);
      await expect(clips.nth(1)).toHaveAttribute('aria-pressed', 'true');
      await expect(clips.nth(2)).toHaveAttribute('aria-pressed', 'false');
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');
    } finally {
      await app.close();
    }
  }));

test('在素材监视器预览时，点击时间轴刻度或轨道空白处切回成片监视器', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const monitors = page.getByRole('group', { name: '监视器' });
      const sourceMode = monitors.getByRole('button', { name: '素材', exact: true });
      const programMode = monitors.getByRole('button', { name: '成片', exact: true });
      const card = page.getByRole('button', { name: '预览素材：开场 · 第 1 版' });

      await card.click();
      await expect(sourceMode).toHaveAttribute('aria-pressed', 'true');
      await page.locator('.timeline-editor-time-area').click({ position: { x: 60, y: 20 } });
      await expect(programMode).toHaveAttribute('aria-pressed', 'true');

      await card.click();
      await expect(sourceMode).toHaveAttribute('aria-pressed', 'true');
      // 配乐轨是空的，点它的空白处。
      await page
        .locator('.timeline-editor-edit-row')
        .nth(1)
        .click({ position: { x: 300, y: 30 } });
      await expect(programMode).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await app.close();
    }
  }));

test('配乐、音效轨：空的不显示，用「+」添加、标签上删除；删到空的轨道保留到手动删除', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const adopted = await seedResult(
      f,
      segment.id,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
    );
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        title: '开场',
        adoptedResultId: adopted.id,
        adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const music = join(f.root, 'music.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:duration=1',
      music,
    ]);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    editor.get(f.video.id);
    await editor.import({ videoId: f.video.id, path: music, kind: 'audio' });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const musicLabel = page.locator('.edit-track-labels [data-track="music"]');
      const sfxLabel = page.locator('.edit-track-labels [data-track="sfx"]');
      await expect(page.locator('.edit-track-labels [data-track]')).toHaveCount(1);
      await expect(musicLabel).toHaveCount(0);

      // 没有音轨时把音频拖到时间轴，自动放进配乐轨。
      await page
        .getByLabel('音频素材：music.wav', { exact: true })
        .dragTo(page.locator('.timeline-editor-edit-row').nth(1), {
          targetPosition: { x: 20, y: 30 },
        });
      await expect(page.locator('.edit-timeline-clip.music')).toHaveCount(1);
      await expect(musicLabel).toHaveText('配乐');
      await expect(page.getByRole('button', { name: '删除配乐轨' })).toBeDisabled();

      // 删掉最后一个片段，配乐轨留着，可以手动删除。
      await expect(page.locator('.edit-timeline-clip.music')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page.keyboard.press('Delete');
      await expect(page.locator('.edit-timeline-clip.music')).toHaveCount(0);
      await expect(musicLabel).toHaveCount(1);
      await musicLabel.hover();
      await page.getByRole('button', { name: '删除配乐轨' }).click();
      await expect(musicLabel).toHaveCount(0);

      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加音效轨', exact: true }).click();
      await expect(sfxLabel).toHaveText('音效');
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(sfxLabel).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
