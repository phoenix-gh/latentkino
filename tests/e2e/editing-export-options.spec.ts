import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultCoverTemplate, emptyVideoCover } from '../../src/shared/cover';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { launchDesktop } from './helpers/desktop';
import { queueSaveDialog } from './helpers/native-dialogs';

async function openAlignedMenu(page: Page, name: string, side: 'bottom' | 'top') {
  const trigger = page.getByRole('button', { name, exact: true });
  await trigger.scrollIntoViewIfNeeded();
  const anchor = await trigger.evaluate((element) => {
    const { top, right, bottom } = element.getBoundingClientRect();
    return { top, right, bottom };
  });
  await trigger.click();
  const menu = page.getByRole('menu', { name, exact: true });
  await expect(menu).toHaveAttribute('data-side', side);
  await expect
    .poll(() =>
      menu.evaluate(
        (element, { anchor, side }) => {
          const bounds = element.getBoundingClientRect();
          const gap = side === 'bottom' ? bounds.top - anchor.bottom : anchor.top - bounds.bottom;
          return {
            width: bounds.width,
            rightAligned: Math.abs(bounds.right - anchor.right) < 1,
            gap: Math.round(gap),
            insideWindow:
              bounds.left >= 0 &&
              bounds.right <= innerWidth &&
              bounds.top >= 0 &&
              bounds.bottom <= innerHeight,
          };
        },
        { anchor, side },
      ),
    )
    .toEqual({ width: 160, rightAligned: true, gap: 4, insideWindow: true });
}

test('更多导出：保存 SRT、取消保存、导出无字幕版，保留字幕轨并复制视频号发布 JSON', async () =>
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
    const coverImage = await fixture.assets.media.importFile(
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const cover = emptyVideoCover(defaultCoverTemplate(fixture.project.name), fixture.video.title);
    const description = '小狐狸说：“到了！”\n#原创动画 #动画短片 #原创动画';
    const shortTitle = '小狐狸第一次看海';
    fixture.db.put(
      'video',
      fixture.video.id,
      {
        ...fixture.video,
        cover: {
          ...cover,
          adoptedFileId: coverImage.id,
        },
      },
      fixture.video.revision,
    );
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const publishPage = page.getByRole('button', { name: '发布视频', exact: true });
      await publishPage.click();
      await expect(page.getByRole('heading', { name: '发布视频', exact: true })).toBeVisible();
      // 捕获交给剪贴板的原文，让桌面测试不改动用户剪贴板里的内容。
      const clipboard = await page.evaluateHandle(() => {
        const capture = { text: '' };
        navigator.clipboard.writeText = async (text) => {
          capture.text = text;
        };
        return capture;
      });
      await page.getByRole('tab', { name: '视频号', exact: true }).click();
      const copyButton = page.getByRole('button', { name: '复制视频号发布 JSON' });
      await page.getByLabel('发布标题（简体中文）').fill(shortTitle);
      await page.getByLabel('视频简介（简体中文）').fill(description);
      await copyButton.click();
      await expect(
        page.getByText(/已复制视频号发布 JSON。.*在「成片剪辑」导出当前版本/),
      ).toBeVisible();
      const expectedInfo = {
        source: 'mk-video-studio',
        version: 1,
        platform: 'wechat-channels',
        shortTitle,
        description,
        topics: ['原创动画', '动画短片'],
        videoPath: '',
        coverPath: fixture.assets.media.resolve(coverImage.id),
      };
      expect(JSON.parse((await clipboard.jsonValue()).text)).toEqual(expectedInfo);
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(copyButton).toHaveCount(0);
      for (const name of ['自动生成字幕', '导出成片']) {
        const group = page.locator('.split-button-group').filter({
          has: page.getByRole('button', { name, exact: true }),
        });
        const buttons = group.getByRole('button');
        await expect(buttons).toHaveCount(2);
        const geometry = await buttons.evaluateAll(([action, trigger]) => {
          const actionBounds = action.getBoundingClientRect();
          const triggerBounds = trigger.getBoundingClientRect();
          const actionStyle = getComputedStyle(action);
          const triggerStyle = getComputedStyle(trigger);
          return {
            joined: Math.abs(triggerBounds.left - actionBounds.right) < 1,
            triggerWidth: triggerBounds.width,
            triggerHeight: triggerBounds.height,
            aligned:
              actionBounds.top === triggerBounds.top &&
              actionBounds.height === triggerBounds.height,
            sameColor: actionStyle.backgroundColor === triggerStyle.backgroundColor,
            innerRadii: [
              actionStyle.borderTopRightRadius,
              actionStyle.borderBottomRightRadius,
              triggerStyle.borderTopLeftRadius,
              triggerStyle.borderBottomLeftRadius,
            ],
            outerRounded:
              parseFloat(actionStyle.borderTopLeftRadius) > 0 &&
              parseFloat(triggerStyle.borderBottomRightRadius) > 0,
            divider: triggerStyle.borderLeftWidth,
          };
        });
        await expect(buttons.first()).toHaveAttribute('data-variant', 'default');
        await expect(buttons.last()).toHaveAttribute('data-variant', 'default');
        expect(geometry).toEqual({
          joined: true,
          triggerWidth: 32,
          triggerHeight: 32,
          aligned: true,
          sameColor: true,
          innerRadii: ['0px', '0px', '0px', '0px'],
          outerRounded: true,
          divider: '1px',
        });
      }
      await openAlignedMenu(page, '更多字幕选项', 'bottom');
      await page.getByRole('menuitem', { name: '双语字幕' }).click();
      const bilingualDialog = page.getByRole('dialog', { name: '双语字幕' });
      await expect(bilingualDialog.getByRole('combobox', { name: '第二行语言' })).toBeVisible();
      await bilingualDialog.getByRole('button', { name: '取消' }).click();
      // 小窗口里将字幕按钮滚到可视区底边，菜单应向上展开。
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      await page.setViewportSize({ width: viewport.width, height: 420 });
      const moreSubtitles = page.getByRole('button', { name: '更多字幕选项' });
      await moreSubtitles.evaluate((button) => button.scrollIntoView({ block: 'end' }));
      await openAlignedMenu(page, '更多字幕选项', 'top');
      await page.keyboard.press('Escape');
      await expect(moreSubtitles).toBeFocused();
      await page.setViewportSize(viewport);
      const subtitlePath = join(fixture.root, 'subtitles.srt');
      await queueSaveDialog(app, { path: subtitlePath });
      await openAlignedMenu(page, '更多导出', 'bottom');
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
      await publishPage.click();
      await copyButton.click();
      await expect(page.getByText('已复制视频号发布 JSON。', { exact: true })).toBeVisible();
      expect(JSON.parse((await clipboard.jsonValue()).text)).toEqual({
        ...expectedInfo,
        videoPath: fixture.assets.media.resolve(state.outputs.at(-1)!.fileId!),
      });
    } finally {
      await app.close();
    }
  }));
