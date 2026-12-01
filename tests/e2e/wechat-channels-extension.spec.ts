import { chromium, expect, test, type Page } from '@playwright/test';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFrameFixture } from '../helpers/continuous-fixture';

const origin = 'https://channels.weixin.qq.com';
const publishUrl = origin + '/platform/post/create';
const extensionDirectory = resolve('src/extensions/publish-assistant');

// 拦截测试站点的页面响应，使用真实扩展、文件权限、媒体解码和上传控件。测试数据不会发到微信。
const formFixture = resolve('tests/fixtures/wechat-channels-publish.html');

async function extensionClipboard(page: Page) {
  // 仅在扩展的隔离执行环境替换读取结果，不改 Windows 剪贴板，也不给网页增加能指定文件的接口。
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

test('视频号扩展从 Studio JSON 填写同源表单，读取本机成片和封面并留在预览', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-wechat-extension-'));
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
    const videoPath = join(directory, '成片 #1 100%.mp4');
    await copyFile(await createFrameFixture({ directory, kind: 'cfr', audio: false }), videoPath);
    const coverPath = join(directory, '本集封面 #1.png');
    await copyFile(resolve('tests/fixtures/visuals/forest.png'), coverPath);
    await context.route(origin + '/**', async (route) => {
      const inner = new URL(route.request().url()).pathname === '/form-fixture';
      await route.fulfill(
        inner
          ? { path: formFixture, contentType: 'text/html; charset=utf-8' }
          : {
              contentType: 'text/html',
              body: new URL(route.request().url()).searchParams.has('portrait')
                ? '<iframe src="/form-fixture?portrait"></iframe>'
                : '<iframe src="/form-fixture"></iframe>',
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
      platform: 'wechat-channels',
      shortTitle: '小狐狸第一次看海',
      description: '第一行\n第二行 #动画',
      topics: ['动画', '原创'],
      videoPath,
      coverPath,
    };
    await setClipboard('普通文本');
    await button.click();
    await expect(page.getByRole('status')).toContainText('请先在 Studio');
    await setClipboard(JSON.stringify({ ...info, videoPath: join(directory, '丢失.mp4') }));
    await button.click();
    await expect(page.getByRole('status')).toContainText('无法读取成片');
    await setClipboard(JSON.stringify(info));
    await button.click();
    const frame = page.frameLocator('iframe');
    await expect(frame.locator('input[placeholder]')).toHaveValue(info.shortTitle);
    await expect
      .poll(() => frame.locator('[contenteditable]').innerText())
      .toBe('第一行\n第二行 #动画\n#原创');
    await expect
      .poll(() =>
        frame.locator('video').evaluate((element) => (element as HTMLVideoElement).videoWidth),
      )
      .toBe(160);
    for (const name of ['个人主页封面', '分享封面']) {
      await expect
        .poll(() =>
          frame
            .getByRole('img', { name })
            .evaluate((element) => (element as HTMLImageElement).naturalWidth),
        )
        .toBeGreaterThan(0);
    }
    await expect(page.getByRole('status')).toContainText('请核对表单');
    await expect(frame.locator('#submits')).toHaveText('0');
    await page.evaluate(() => history.pushState({}, '', '/platform/post/list'));
    await expect(button).toHaveCount(0);
    await page.goBack();
    await expect(button).toBeVisible();

    await page.goto(publishUrl + '?portrait');
    const setPortraitClipboard = await extensionClipboard(page);
    const question = 'Milo 为什么听不见雨声？';
    const description = '第一段\n\n第二段\n第三行';
    await setPortraitClipboard(
      JSON.stringify({
        ...info,
        shortTitle: question + '原来是树林里的声音变了 | A story about rain',
        description,
        topics: [],
      }),
    );
    await button.click();
    await expect.soft(frame.locator('input[placeholder]')).toHaveValue(question);
    await expect(frame.locator('[contenteditable]')).toHaveText(description, {
      useInnerText: true,
    });
    await expect
      .soft(frame.getByRole('img', { name: '个人主页封面' }))
      .toHaveAttribute('src', /blob:/);
    await expect(frame.locator('#early-confirms')).toHaveText('0');
    await expect(page.getByRole('status')).toContainText('短标题已缩短');
    await expect(frame.locator('#submits')).toHaveText('0');
    const acceptedTitle = 'Studio learns about rain today';
    await setPortraitClipboard(
      JSON.stringify({ ...info, shortTitle: acceptedTitle, coverPath: '' }),
    );
    await button.click();
    await expect(frame.locator('input[placeholder]')).toHaveValue(acceptedTitle);
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
