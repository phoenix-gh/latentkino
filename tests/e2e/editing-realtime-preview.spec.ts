import { test, expect, type Page } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { join } from 'node:path';

// 时间轴左侧留白 10px，默认缩放每秒 80px。
function rulerX(seconds: number) {
  return 10 + seconds * 80;
}

async function visibleTrack(page: Page) {
  const visible = page.locator('.edit-monitor video[data-visible="true"]');
  await expect(visible).toHaveCount(1);
  return visible.getAttribute('data-track');
}

test('整片监视器按时间轴实时播放，不生成预览文件', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true });
    const adopted = await seedResult(f, segment.id, path);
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
      'sine=frequency=880:duration=1',
      music,
    ]);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.locator('.edit-timeline-clip.video')).toHaveCount(1);
      await expect(page.getByText('生成当前剪辑预览')).toHaveCount(0);
      await expect(page.getByText('预览待更新')).toHaveCount(0);

      // 用「+」添加 V2 并拖入素材，再把开始时间设为 0.25 秒：V2 覆盖 0.25–1.25 秒。
      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加视频轨', exact: true }).click();
      await page
        .getByRole('button', { name: '预览素材：开场 · 第 1 版' })
        .dragTo(page.locator('.timeline-editor-edit-row').first(), {
          targetPosition: { x: 60, y: 30 },
        });
      await expect(page.locator('.edit-timeline-clip.video2')).toHaveCount(1);
      await page.getByLabel('上层片段开始时间（秒）').fill('0.25');
      await page.getByLabel('上层片段开始时间（秒）').blur();

      const ruler = page.locator('.timeline-editor-time-area-interact');
      await ruler.click({ position: { x: rulerX(0.5), y: 10 } });
      await expect.poll(() => visibleTrack(page)).toBe('video2');
      await ruler.click({ position: { x: rulerX(0.05), y: 10 } });
      await expect.poll(() => visibleTrack(page)).toBe('video');
      // V1 在 1 秒结束，V2 延续到 1.25 秒：之后仍显示 V2，不黑屏。
      await ruler.click({ position: { x: rulerX(1.1), y: 10 } });
      await expect.poll(() => visibleTrack(page)).toBe('video2');
      await ruler.click({ position: { x: rulerX(0.05), y: 10 } });
      await expect
        .poll(() =>
          page
            .locator('.edit-monitor video[data-visible="true"]')
            .evaluate((video) => (video as HTMLVideoElement).readyState),
        )
        .toBeGreaterThanOrEqual(2);

      const timeText = await page.locator('.edit-time').innerText();
      await page.getByRole('button', { name: '播放剪辑预览', exact: true }).click();
      await expect.poll(() => page.locator('.edit-time').innerText()).not.toBe(timeText);
      // 播到成片结尾自动停止，时间停在结尾；再点播放从头开始。
      await expect(page.getByRole('button', { name: '播放剪辑预览', exact: true })).toBeVisible({
        timeout: 10000,
      });
      await expect(page.locator('.edit-time')).toHaveText('00:01.25 / 00:01.25');
      await page.getByRole('button', { name: '播放剪辑预览', exact: true }).click();
      await page.getByRole('button', { name: '暂停预览', exact: true }).click();
      const restarted = await page.locator('.edit-time').innerText();
      expect(Number(restarted.slice(3, 8))).toBeLessThan(0.9);

      const outputs = await page.evaluate(async (videoId) => {
        const result = await window.studio.editing.get({ videoId });
        return result.ok ? result.value.outputs.length : -1;
      }, f.video.id);
      expect(outputs).toBe(0);

      // 顶栏：没有分割、删除按钮，「+」菜单添加视频轨，轨道标签只是色块文字。
      await expect(page.getByRole('button', { name: '分割', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '删除', exact: true })).toHaveCount(0);
      await expect(page.locator('.edit-track-labels [data-track="video"]')).toHaveText('V1');
      // 没有音频片段时不显示空的配乐、音效轨。
      await expect(page.locator('.edit-track-labels [data-track="music"]')).toHaveCount(0);
      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page
        .getByRole('menu', { name: '添加轨道' })
        .getByRole('menuitem', { name: '添加视频轨', exact: true })
        .click();
      await expect(page.locator('.edit-track-labels [data-track="video3"]')).toHaveText('V3');

      // S 在播放头处分割选中片段；右键菜单也有同样的操作。
      const mainClips = page.locator('.edit-timeline-clip.video');
      await mainClips.first().click({ position: { x: 40, y: 20 } });
      // 播放头竖线停在刚才左键的位置，右键点在旁边。
      await mainClips.first().click({ button: 'right', position: { x: 60, y: 20 } });
      await expect(
        page
          .getByRole('menu', { name: '剪辑片段操作' })
          .getByRole('menuitem', { name: '在播放头处分割' }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await page.keyboard.press('s');
      await expect(mainClips).toHaveCount(2);

      // 空格切换播放；焦点在播放按钮上时也只切换一次。
      await page.getByRole('button', { name: '播放剪辑预览', exact: true }).click();
      await expect(page.getByRole('button', { name: '暂停预览', exact: true })).toBeVisible();
      await page.keyboard.press(' ');
      await expect(page.getByRole('button', { name: '播放剪辑预览', exact: true })).toBeVisible();
      await page.keyboard.press(' ');
      await expect(page.getByRole('button', { name: '暂停预览', exact: true })).toBeVisible();
      await page.keyboard.press(' ');

      // 片段外观：视频片段铺缩略图条，音频片段画波形，静音的上层片段带静音图标。
      await expect(
        page.locator('.edit-timeline-clip.video .edit-clip-filmstrip').first(),
      ).toBeVisible({ timeout: 15000 });
      const filmstripImage = await page
        .locator('.edit-timeline-clip.video .edit-clip-filmstrip > *')
        .first()
        .evaluate((tile) => getComputedStyle(tile).backgroundImage);
      expect(filmstripImage).toContain('studio-media');
      await expect(
        page.locator('.edit-timeline-clip.video2').getByLabel('静音', { exact: true }),
      ).toBeVisible();
      await queueOpenDialog(app, { paths: [music] });
      await page.getByRole('button', { name: '导入素材', exact: true }).click();
      await page.getByRole('menuitem', { name: '导入音频', exact: true }).click();
      await page
        .getByLabel('音频素材：music.wav', { exact: true })
        .dragTo(page.locator('.timeline-editor-edit-row').nth(3), {
          targetPosition: { x: 20, y: 30 },
        });
      await expect(page.locator('.edit-timeline-clip.music')).toHaveCount(1);
      await expect
        .poll(() => page.locator('.edit-timeline-clip.music .edit-clip-waveform line').count(), {
          timeout: 15000,
        })
        .toBeGreaterThan(0);
      // 音轨素材也能在整片监视器里加载，不报「素材无法播放」。
      await page.locator('.timeline-editor-time-area-interact').click({
        position: { x: rulerX(0.5), y: 10 },
      });
      await expect
        .poll(() =>
          page
            .locator('.edit-monitor audio[data-track="music"]')
            .evaluateAll((elements) =>
              Math.max(...elements.map((element) => (element as HTMLAudioElement).readyState)),
            ),
        )
        .toBeGreaterThanOrEqual(2);
      await expect(page.getByText('素材无法播放', { exact: false })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
