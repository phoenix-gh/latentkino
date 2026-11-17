import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { launchDesktop, closeDesktop } from './helpers/desktop';

test('duration fields and drag handles preserve shot identity, duration and enabled state', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'mk-tool-shots-'));
  const server = await createServer({
    configFile: resolve('vite.renderer.config.ts'),
    cacheDir: join(root, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  let application: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    await server.listen();
    const address = server.httpServer!.address();
    if (!address || typeof address === 'string') throw new Error('Missing Vite address');
    application = await launchDesktop(root);
    await application.evaluate(
      ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url),
      `http://127.0.0.1:${address.port}`,
    );
    const page = await application.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    const totalDuration = page.getByLabel('时长（秒）', { exact: true });
    await expect(totalDuration).toHaveAttribute('min', '1');
    await totalDuration.fill('1');
    await expect(totalDuration).toHaveValue('1');
    await totalDuration.fill('5');
    for (let index = 0; index < 3; index += 1)
      await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    const durationField = page.getByLabel('镜头 1 持续时间（秒）', { exact: true });
    await expect(durationField).toHaveValue('5.00');
    await expect(durationField).toHaveCSS('border-top-width', '0px');
    await expect(durationField).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(durationField).toHaveCSS('font-size', '13px');
    await expect(page.locator('.h3-shot-duration > span').first()).toHaveText('s');
    await page.getByRole('heading', { name: 'H3 视频生成', exact: true }).click();
    await expect(durationField).not.toBeFocused();
    await durationField.hover();
    await page.mouse.wheel(0, -100);
    await expect(durationField).toHaveValue('5.10');
    await page.mouse.wheel(0, 100);
    await expect(durationField).toHaveValue('5.00');
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    await durationField.evaluate((element) => {
      element.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }),
      );
      element.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }),
      );
    });
    await expect(durationField).toHaveValue('5.20');
    await durationField.fill('3.25');
    await durationField.hover();
    await page.mouse.wheel(0, -100);
    await expect(durationField).toHaveValue('3.35');
    await page.getByRole('heading', { name: 'H3 视频生成', exact: true }).click();
    await expect(durationField).toHaveValue('3.35');
    await durationField.fill('0.5');
    await durationField.press('Tab');
    const wheelCanceled = await durationField.evaluate(
      (element) =>
        !element.dispatchEvent(
          new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }),
        ),
    );
    expect(wheelCanceled).toBe(true);
    await expect(durationField).toHaveValue('0.50');
    for (const [index, text] of ['动作甲', '动作乙', '动作丙'].entries())
      await page.getByLabel(`镜头 ${index + 1} 描述`, { exact: true }).fill(text);
    const durationBounds = await durationField.boundingBox();
    const firstLine = await page
      .getByLabel('镜头 1 描述', { exact: true })
      .locator('p')
      .first()
      .boundingBox();
    const suffixBounds = await page.locator('.h3-shot-duration > span').first().boundingBox();
    expect(Math.abs(durationBounds!.y - firstLine!.y)).toBeLessThan(1);
    expect(firstLine!.x - (suffixBounds!.x + suffixBounds!.width)).toBeLessThanOrEqual(6);
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).fill('3');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).press('Tab');
    await page.getByLabel('镜头 3 持续时间（秒）', { exact: true }).fill('4');
    await page.getByLabel('镜头 3 持续时间（秒）', { exact: true }).press('Tab');
    await page.getByRole('switch', { name: '镜头 1 启用', exact: true }).click();
    await expect(page.locator('.h3-shot-times input')).toHaveCount(3);
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('6');
    const originalIds = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('h3-video-archive-v1')!).input.shots.map(
        (shot: { id: string }) => shot.id,
      ),
    );
    await page
      .getByRole('button', { name: '拖动调整镜头 3 顺序', exact: true })
      .dragTo(page.getByRole('group', { name: '镜头 1', exact: true }));
    await expect(page.getByLabel('镜头 1 描述', { exact: true })).toHaveText('动作丙');
    await expect(page.getByLabel('镜头 2 描述', { exact: true })).toHaveText('动作甲');
    await expect(page.getByRole('switch', { name: '镜头 2 启用', exact: true })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await expect(page.getByLabel('镜头 1 持续时间（秒）', { exact: true })).toHaveValue('4.00');
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('3.00');
    await expect(page.getByLabel('镜头 3 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    const movedIds = await page.evaluate(() =>
      JSON.parse(localStorage.getItem('h3-video-archive-v1')!).input.shots.map(
        (shot: { id: string }) => shot.id,
      ),
    );
    expect(movedIds).toEqual([originalIds[2], originalIds[0], originalIds[1]]);
    await page.getByRole('button', { name: '拖动调整镜头 1 顺序', exact: true }).press('ArrowDown');
    await expect(page.getByLabel('镜头 1 描述', { exact: true })).toHaveText('动作甲');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).fill('5');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).press('Tab');
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('6');
    await page.getByRole('switch', { name: '镜头 1 启用', exact: true }).click();
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('11');
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('4.00');
    await expect(page.getByLabel('镜头 3 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    await page
      .locator('.h3-shot-list')
      .screenshot({ path: testInfo.outputPath('shot-duration-and-drag.png') });
  } finally {
    if (application) await closeDesktop(application);
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
