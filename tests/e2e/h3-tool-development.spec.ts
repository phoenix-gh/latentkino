import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';
import { launchDesktop, closeDesktop } from './helpers/desktop';

test('tool layout survives development stylesheet loading and hot updates', async ({}, testInfo) => {
  const root = await mkdtemp(join(tmpdir(), 'mk-h3-development-'));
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
    const url = `http://127.0.0.1:${address.port}`;
    // 工具布局跟随公共样式一起送达，不能依赖开发服务中可能滞留空内容的独立 CSS 模块。
    const stylesheet = await fetch(`${url}/styles.css`);
    expect((await stylesheet.text()).includes('.h3-tool-layout')).toBe(true);
    application = await launchDesktop(root);
    await application.evaluate(
      ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url),
      url,
    );
    const page = await application.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(page.locator('.h3-shot-row')).toHaveCount(0);
    await expect(page.locator('.h3-shot-editor > button')).toHaveCount(0);
    const brief = page.getByLabel('视频提示词', { exact: true });
    const emptyBriefHeight = (await brief.boundingBox())!.height;
    const editorHeight = (await page.locator('.h3-tool-editor').boundingBox())!.height;
    expect(emptyBriefHeight).toBeGreaterThan(editorHeight * 0.6);
    await page
      .locator('.h3-shot-heading')
      .getByRole('button', { name: '添加镜头', exact: true })
      .click();
    await expect(page.locator('.h3-shot-row')).toHaveCount(1);
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveJSProperty('readOnly', true);
    const shotSwitch = page.getByRole('switch', { name: '镜头 1 启用', exact: true });
    await expect(shotSwitch).toHaveAttribute('aria-checked', 'true');
    await shotSwitch.click();
    await expect(shotSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.locator('.h3-shot-row')).toHaveClass(/is-disabled/);
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem('h3-video-archive-v1')!).input.shots[0].enabled,
      ),
    ).toBe(false);
    await shotSwitch.click();
    await expect(shotSwitch).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    await shotSwitch.click();
    await expect(page.locator('.h3-shot-times input')).toHaveCount(2);
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('2');
    await expect(page.getByLabel('镜头 1 持续时间（秒）', { exact: true })).toHaveValue('5.00');
    await page.getByRole('group', { name: '镜头 2', exact: true }).hover();
    const imageAction = await page
      .getByRole('button', { name: '编辑镜头 2 分镜图', exact: true })
      .boundingBox();
    const moveAction = await page
      .getByRole('button', { name: '拖动调整镜头 2 顺序', exact: true })
      .boundingBox();
    expect(moveAction!.x).toBeGreaterThan(imageAction!.x);
    expect(moveAction!.x - imageAction!.x).toBeLessThan(36);
    await page
      .locator('.h3-shot-list')
      .screenshot({ path: testInfo.outputPath('h3-shot-layout.png') });
    await shotSwitch.click();
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    await page.getByRole('button', { name: '删除镜头 2', exact: true }).click();
    expect(
      await brief.evaluate(
        (element) =>
          (element.getBoundingClientRect().height + 0.1) /
          parseFloat(getComputedStyle(element).lineHeight),
      ),
    ).toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: '删除镜头 1', exact: true }).click();
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveJSProperty(
      'readOnly',
      false,
    );
    await expect
      .poll(async () => (await brief.boundingBox())!.height)
      .toBeGreaterThan(editorHeight * 0.6);
    const selectMedia = page.getByRole('button', { name: '选择素材', exact: true });
    await expect(selectMedia).toBeDisabled();
    const seedMode = page.getByRole('combobox', { name: '种子模式', exact: true });
    await expect(seedMode).toContainText('随机');
    await seedMode.click();
    await page.getByRole('option', { name: '固定 · 指定数值，便于复用', exact: true }).click();
    const seedDialog = page.getByRole('dialog', { name: '固定种子', exact: true });
    await seedDialog.getByLabel('种子数值', { exact: true }).fill('-1');
    await expect(
      seedDialog.getByRole('button', { name: '使用固定种子', exact: true }),
    ).toBeDisabled();
    await seedDialog.getByLabel('种子数值', { exact: true }).fill('0');
    await expect(
      seedDialog.getByRole('button', { name: '使用固定种子', exact: true }),
    ).toBeEnabled();
    await seedDialog.getByLabel('种子数值', { exact: true }).fill('2147483648');
    await expect(
      seedDialog.getByRole('button', { name: '使用固定种子', exact: true }),
    ).toBeDisabled();
    await seedDialog.getByLabel('种子数值', { exact: true }).fill('42');
    await seedDialog.getByRole('button', { name: '使用固定种子', exact: true }).click();
    await expect(seedMode).toContainText('固定');
    await expect(seedMode).toHaveAttribute('title', /42/);
    await seedMode.click();
    await page.getByRole('option', { name: '修改固定数值', exact: true }).click();
    await expect(seedDialog.getByLabel('种子数值', { exact: true })).toHaveValue('42');
    await seedDialog.getByRole('button', { name: '关闭固定种子', exact: true }).click();
    await seedMode.click();
    await page.getByRole('option', { name: '随机 · 每次生成新变化', exact: true }).click();
    await expect(seedMode).toContainText('随机');
    expect(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem('h3-video-archive-v1')!).input.seed,
      ),
    ).toBe(-1);
    for (const mode of ['首帧', '尾帧', '首尾帧', '参考']) {
      await page.getByRole('radio', { name: mode, exact: true }).click();
      await expect(selectMedia).toBeEnabled();
    }
    await page.getByRole('radio', { name: '文生视频', exact: true }).click();
    await expect(selectMedia).toBeDisabled();
    await expect(page.getByRole('dialog', { name: '选择素材', exact: true })).toHaveCount(0);
    const layout = page.locator('.h3-tool-layout');
    await expect(layout).toHaveCSS('display', 'grid');
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800),
    );
    const footer = page.locator('.h3-tool-footer');
    await expect(page.locator('.h3-tool-controls > .h3-tool-footer')).toHaveCount(1);
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveCSS(
      'border-top-width',
      '0px',
    );
    await expect
      .poll(() => footer.evaluate((element) => element.getBoundingClientRect().height))
      .toBeLessThanOrEqual(52);
    expect(
      await page
        .locator('.h3-tool-parameters')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    const parameters = await page.getByLabel('生成参数', { exact: true }).boundingBox();
    const generate = await page
      .getByRole('button', { name: '生成视频', exact: true })
      .boundingBox();
    expect(generate!.y).toBeLessThan(parameters!.y + parameters!.height);
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeInViewport();
    await page.getByLabel('时长（秒）', { exact: true }).fill('7');
    await page.getByLabel('自动整理为 H3 格式后生成', { exact: true }).check();
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('7');
    await expect(page.getByLabel('自动整理为 H3 格式后生成', { exact: true })).toBeChecked();
    const controls = await page.locator('.h3-tool-controls').boundingBox();
    const output = await page.locator('.h3-tool-production').boundingBox();
    expect(output!.x).toBeGreaterThan(controls!.x + controls!.width);
    await page.getByRole('tab', { name: '分镜图', exact: true }).click();
    await expect(page.getByRole('region', { name: '分镜图编辑', exact: true })).toBeVisible();
    const hotStylesheet = page.waitForResponse((response) =>
      response.url().includes('/styles.css?'),
    );
    server.watcher.emit('change', resolve('src/renderer/styles.css'));
    expect((await (await hotStylesheet).text()).includes('.h3-tool-layout')).toBe(true);
    await expect(layout).toHaveCSS('display', 'grid');
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('h3-development.png') });
  } finally {
    if (application) await closeDesktop(application);
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
