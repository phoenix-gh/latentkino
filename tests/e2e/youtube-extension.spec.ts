import { chromium, expect, test, type Page } from '@playwright/test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFrameFixture } from '../helpers/continuous-fixture';

const origin = 'https://studio.youtube.com';
const dashboardUrl = origin + '/channel/UCtest';
const extensionDirectory = resolve('src/extensions/publish-assistant');
const formFixture = resolve('tests/fixtures/youtube-publish.html');

async function extensionClipboard(page: Page) {
  const session = await page.context().newCDPSession(page);
  let world: number | undefined;
  session.on('Runtime.executionContextCreated', ({ context }) => {
    if (
      context.origin.startsWith('chrome-extension://') &&
      context.auxData?.frameId === mainFrameId
    )
      world = context.id;
  });
  const { frameTree } = await session.send('Page.getFrameTree');
  const mainFrameId = frameTree.frame.id;
  await session.send('Runtime.enable');
  await expect.poll(() => world).toBeDefined();
  return async (text: string) => {
    const result = await session.send('Runtime.evaluate', {
      contextId: world,
      expression:
        'Object.defineProperty(navigator.clipboard,"readText",{configurable:true,value:async()=>' +
        JSON.stringify(text) +
        '})',
    });
    expect(result.exceptionDetails).toBeUndefined();
  };
}

test('YouTube 扩展从 Studio JSON 自动打开上传弹窗、上传成片与缩略图、填写标题简介且不自动发布', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-youtube-extension-'));
  const context = await chromium.launchPersistentContext(join(directory, 'browser'), {
    channel: 'chromium',
    executablePath: process.env.MK_STUDIO_TEST_CHROMIUM,
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--disable-extensions-except=' + extensionDirectory,
      '--load-extension=' + extensionDirectory,
    ],
  });
  try {
    const videoPath = join(directory, 'Episode 1 16x9.mp4');
    await copyFile(await createFrameFixture({ directory, kind: 'cfr', audio: false }), videoPath);
    const coverPath = join(directory, 'YouTube Thumb #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath);
    await context.route(origin + '/**', async (route) => {
      await route.fulfill({ path: formFixture, contentType: 'text/html; charset=utf-8' });
    });
    const page = context.pages()[0];
    await page.goto(dashboardUrl);
    const button = page.getByRole('button', { name: 'MK 发布' });
    await expect(button).toBeVisible();
    const setClipboard = await extensionClipboard(page);

    const info = {
      source: 'mk-video-studio',
      version: 1,
      platform: 'youtube',
      title: 'Rainy Day Indoor Camping: Starry Room Story',
      description: 'A cozy slow English story for kids.\nSubscribe for more!',
      videoPath,
      coverPath,
    };

    // 非 JSON 与其他平台 JSON 均应报错拒绝。
    await setClipboard('plain text');
    await button.click();
    await expect(page.getByRole('status')).toContainText('YouTube 发布 JSON');

    await setClipboard(
      JSON.stringify({
        source: 'mk-video-studio',
        version: 1,
        platform: 'bilibili',
        title: 'B站测试',
        description: '',
        tags: [],
        videoPath: '',
        coverPath: '',
      }),
    );
    await button.click();
    await expect(page.getByRole('status')).toContainText('不是 Studio 的 YouTube 发布 JSON');

    // 正常 YouTube JSON：自动打开上传窗口、上传视频、填写标题简介、上传缩略图且不自动发布。
    await setClipboard(JSON.stringify(info));
    await button.click();
    await expect
      .poll(() =>
        page.locator('video').evaluate((element) => (element as HTMLVideoElement).videoWidth),
      )
      .toBe(160);
    await expect.poll(() => page.locator('#title-textarea #textbox').innerText()).toBe(info.title);
    await expect
      .poll(() => page.locator('#description-textarea #textbox').innerText())
      .toBe(info.description);
    await expect
      .poll(() =>
        page
          .getByRole('img', { name: 'Video thumbnail' })
          .evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(page.getByRole('status')).toContainText('YouTube Studio');
    await expect(page.locator('#publishes')).toHaveText('0');
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
