import { chromium, expect, test, type Page } from '@playwright/test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFrameFixture } from '../helpers/continuous-fixture';

const origin = 'https://member.bilibili.com';
const publishUrl = origin + '/platform/upload/video/frame';
const extensionDirectory = resolve('src/extensions/publish-assistant');
const formFixture = resolve('tests/fixtures/bilibili-publish.html');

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

test('B 站扩展从 Studio JSON 填写同源投稿表单，读取本机成片和封面且不自动投稿', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-bili-extension-'));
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
    const videoPath = join(directory, '成片 16x9 #1.mp4');
    await copyFile(await createFrameFixture({ directory, kind: 'cfr', audio: false }), videoPath);
    const coverPath = join(directory, 'B站封面 16x9 #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath);
    const coverPath4x3 = join(directory, 'B站封面 4x3 #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath4x3);
    await context.route(origin + '/**', async (route) => {
      const inner = new URL(route.request().url()).pathname === '/upload-inner';
      await route.fulfill(
        inner
          ? { path: formFixture, contentType: 'text/html; charset=utf-8' }
          : {
              contentType: 'text/html',
              body: '<iframe src="/upload-inner" style="width:100%;height:700px;border:0"></iframe>',
            },
      );
    });
    const page = context.pages()[0];
    await page.goto(publishUrl);
    const button = page.getByRole('button', { name: 'MK 发布' });
    await expect(button).toBeVisible();
    const setClipboard = await extensionClipboard(page);

    const info = {
      source: 'mk-video-studio',
      version: 1,
      platform: 'bilibili',
      title: '水獭周末摆摊，结果第一单就翻车了？',
      description: '第一段简介\n第二段简介',
      tags: ['动画短片', '搞笑日常'],
      videoPath,
      coverPath,
      coverPath4x3,
    };

    // 非 JSON 与视频号 JSON 均应提示错误，不填表。
    await setClipboard('普通文本');
    await button.click();
    await expect(page.getByRole('status')).toContainText('B 站发布 JSON');

    await setClipboard(
      JSON.stringify({
        source: 'mk-video-studio',
        version: 1,
        platform: 'wechat-channels',
        shortTitle: '测试',
        description: '',
        topics: [],
        videoPath: '',
        coverPath: '',
      }),
    );
    await button.click();
    await expect(page.getByRole('status')).toContainText('不是 Studio 的 B 站发布 JSON');

    // 正常 B 站发布 JSON：上传视频、填写标题/简介/标签、上传并确认封面，且不自动提交。
    await setClipboard(JSON.stringify(info));
    await button.click();
    const frame = page.frameLocator('iframe');
    await expect
      .poll(() =>
        frame.locator('video').evaluate((element) => (element as HTMLVideoElement).videoWidth),
      )
      .toBe(160);
    await expect(frame.locator('#title-input')).toHaveValue(info.title);
    await expect.poll(() => frame.locator('#desc-input').innerText()).toBe(info.description);
    await expect(frame.locator('.label-item-v2-2-container')).toHaveText(info.tags);
    await expect
      .poll(() =>
        frame
          .getByRole('img', { name: '4:3封面' })
          .evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(() =>
        frame
          .getByRole('img', { name: '16:9封面' })
          .evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(frame.locator('#cover-names')).toHaveText(
      'B站封面 4x3 #1.png|B站封面 16x9 #1.png',
    );
    await expect(page.getByRole('status')).toContainText('立即投稿');
    await expect(frame.locator('#submits')).toHaveText('0');

    // 仅提供 16:9 封面时，两处比例卡片应共用同一张封面图。
    await setClipboard(JSON.stringify({ ...info, coverPath4x3: '' }));
    await button.click();
    await expect(frame.locator('#cover-names')).toHaveText(
      'B站封面 16x9 #1.png|B站封面 16x9 #1.png',
    );

    // 离开投稿路由按钮隐藏，返回后重新出现。
    await page.evaluate(() => history.pushState({}, '', '/platform/home'));
    await expect(button).toHaveCount(0);
    await page.goBack();
    await expect(button).toBeVisible();
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
