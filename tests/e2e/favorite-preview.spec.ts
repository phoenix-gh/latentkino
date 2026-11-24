import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createFrameFixture, withContinuousFixture } from '../helpers/continuous-fixture';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';

test('收藏预览并排显示作品和提示词，长文可滚动，窄窗口可查看', async () =>
  withContinuousFixture(async (fixture) => {
    const videoPath = await createFrameFixture({
      directory: fixture.root,
      kind: 'cfr',
      audio: false,
    });
    const audioPath = join(fixture.root, '配音.wav');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-f',
      'lavfi',
      '-i',
      'sine=duration=0.2',
      audioPath,
    ]);
    const entries = [
      {
        kind: 'image',
        name: '森林',
        path: resolve('tests/fixtures/visuals/forest.png'),
        prompt: '林间晨光\n'.repeat(120),
      },
      { kind: 'video', name: '片段', path: videoPath, prompt: '镜头从近景拉远。' },
      { kind: 'audio', name: '旁白', path: audioPath, prompt: '你好，欢迎回来。' },
      {
        kind: 'image',
        name: '早期收藏',
        path: resolve('tests/fixtures/visuals/door.png'),
        prompt: '',
      },
    ];
    for (const entry of entries) {
      const file = await fixture.assets.media.importFile(entry.path);
      fixture.db.put('favorite', randomUUID(), {
        name: entry.name,
        kind: entry.kind,
        prompt: entry.prompt,
        fileId: file.id,
        references:
          entry.name === '森林' ? [{ fileId: file.id, name: '参考森林', kind: 'image' }] : [],
        sourceKey: randomUUID(),
      });
    }
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('tab', { name: '工具箱', exact: true }).click();
      await page.getByRole('button', { name: '收藏库', exact: true }).click();
      for (const entry of entries) {
        const open = page.getByRole('button', { name: `预览收藏 ${entry.name}`, exact: true });
        await open.click();
        const dialog = page.getByRole('dialog', { name: entry.name, exact: true });
        const section = dialog.getByRole('region', {
          name: entry.kind === 'audio' ? '配音文本' : '生成提示词',
        });
        await expect(section.locator('p')).toHaveText(entry.prompt || '这条收藏没有保存提示词。');
        const media = dialog.locator('.favorite-preview');
        await expect(
          media.locator(entry.kind === 'image' ? 'img' : `${entry.kind}[controls]`),
        ).toBeVisible();
        const left = await media.boundingBox();
        const right = await section.boundingBox();
        expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
        if (entry.name === '森林') {
          const references = dialog.getByRole('region', { name: '参考素材' });
          await expect(references.getByRole('img', { name: '参考森林' })).toBeVisible();
          await expect(
            references.getByRole('button', { name: '保存参考素材 参考森林' }),
          ).toBeEnabled();
          expect(await section.locator('p').evaluate((p) => p.scrollHeight > p.clientHeight)).toBe(
            true,
          );
          const initialSize = await page.evaluate(() => ({
            width: innerWidth,
            height: innerHeight,
          }));
          await page.setViewportSize({ width: 520, height: 700 });
          const narrowMedia = await media.boundingBox();
          const narrowText = await section.boundingBox();
          expect(narrowMedia!.y + narrowMedia!.height).toBeLessThanOrEqual(narrowText!.y);
          expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
          await page.setViewportSize(initialSize);
        }
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      }
    } finally {
      await app.close();
    }
  }));
