import { chromium, expect, test, type Page } from '@playwright/test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFrameFixture } from '../helpers/continuous-fixture';

const origin = 'https://creator.douyin.com';
const uploadUrl = origin + '/creator-micro/content/upload';
const extensionDirectory = resolve('src/extensions/publish-assistant');
const formFixture = resolve('tests/fixtures/douyin-publish.html');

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

test('抖音扩展从 Studio JSON 上传成片、跟随 SPA 路由填写标题简介话题并上传封面且不自动发布', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-douyin-extension-'));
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
    const videoPath = join(directory, '抖音成片 9x16 #1.mp4');
    await copyFile(await createFrameFixture({ directory, kind: 'cfr', audio: false }), videoPath);
    const coverPath = join(directory, '抖音封面 3x4 #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath);
    const coverPath4x3 = join(directory, '抖音封面 4x3 #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath4x3);
    await context.route(origin + '/**', async (route) => {
      await route.fulfill({ path: formFixture, contentType: 'text/html; charset=utf-8' });
    });
    const page = context.pages()[0];
    await page.goto(uploadUrl);
    const button = page.getByRole('button', { name: 'MK 发布' });
    await expect(button).toBeVisible();
    const setClipboard = await extensionClipboard(page);

    const info = {
      source: 'mk-video-studio',
      version: 1,
      platform: 'douyin',
      title: '下雨天客厅露营造星空',
      description: '手电筒打在帐篷上太梦幻了 #英语启蒙',
      topics: ['英语启蒙', '动画短片'],
      videoPath,
      coverPath,
      coverPath4x3,
    };

    // 非 JSON 与其他平台 JSON 均应报错拒绝。
    await setClipboard('普通文本');
    await button.click();
    await expect(page.getByRole('status')).toContainText('抖音发布 JSON');

    await setClipboard(
      JSON.stringify({
        source: 'mk-video-studio',
        version: 1,
        platform: 'youtube',
        title: 'YT',
        description: '',
        videoPath: '',
        coverPath: '',
      }),
    );
    await button.click();
    await expect(page.getByRole('status')).toContainText('不是 Studio 的抖音发布 JSON');

    // 正常抖音 JSON：上传视频、SPA 切到发布页后填写标题与带话题简介、切封面 tab 上传确认封面且不自动发布。
    await setClipboard(JSON.stringify(info));
    await button.click();
    await expect
      .poll(() =>
        page.locator('video').evaluate((element) => (element as HTMLVideoElement).videoWidth),
      )
      .toBe(160);
    await expect(page.locator('#title-input')).toHaveValue(info.title);
    await expect
      .poll(() => page.locator('#desc-input').innerText())
      .toBe('手电筒打在帐篷上太梦幻了 #英语启蒙\n#动画短片');
    await expect
      .poll(
        () =>
          page
            .getByRole('img', { name: '竖封面' })
            .evaluate((element) => (element as HTMLImageElement).naturalWidth),
        { timeout: 15000 },
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        () =>
          page
            .getByRole('img', { name: '横封面' })
            .evaluate((element) => (element as HTMLImageElement).naturalWidth),
        { timeout: 15000 },
      )
      .toBeGreaterThan(0);
    await expect(page.locator('#cover-names')).toHaveText(
      '抖音封面 3x4 #1.png|抖音封面 4x3 #1.png',
    );
    await expect(page.getByRole('status')).toContainText('再点抖音的「发布」');
    await expect(page.locator('#publishes')).toHaveText('0');

    // 仅提供 3:4 竖封面时，横竖两处应自动复用同一张封面图。
    await setClipboard(JSON.stringify({ ...info, coverPath4x3: '' }));
    await button.click();
    await expect(page.locator('#cover-names')).toHaveText(
      '抖音封面 3x4 #1.png|抖音封面 3x4 #1.png',
      { timeout: 15000 },
    );

    // 离开上传/发布路由后按钮隐藏，返回后重新显示。
    await page.evaluate(() => history.pushState({}, '', '/creator-micro/home'));
    await expect(button).toHaveCount(0);
    await page.goBack();
    await expect(button).toBeVisible();
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
