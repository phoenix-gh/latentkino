import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { openDatabase } from '../../src/storage/database';
import { MediaStore } from '../../src/storage/media-store';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { emptyStoryboard } from '../../src/features/h3-tool/storyboard-state';
import { createFrameFixture } from '../helpers/continuous-fixture';
import { closeDesktop, launchDesktop } from './helpers/desktop';
import { getNativeDialogCalls } from './helpers/native-dialogs';
import { VIDEO_RECORD_DRAFT_KEY } from '../../src/features/video-records/draft-state';

let server: ViteDevServer;
let rendererUrl: string;
let rendererCache: string;
test.beforeAll(async () => {
  rendererCache = mkdtempSync(join(tmpdir(), 'mk-record-renderer-'));
  server = await createServer({
    configFile: resolve('vite.renderer.config.ts'),
    cacheDir: join(rendererCache, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing renderer address');
  rendererUrl = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  await server?.close();
  if (rendererCache)
    rmSync(rendererCache, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
async function openPage(application: ElectronApplication) {
  const page = await application.firstWindow();
  await application.evaluate(
    ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url),
    rendererUrl,
  );
  await page.getByRole('tab', { name: '工具箱', exact: true }).click();
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  return page;
}
async function chooseRecord(page: Page, name: string) {
  await page.getByRole('button', { name: '打开', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '打开制作记录', exact: true });
  await expect(picker).toBeVisible();
  await picker.locator('.video-record-item').filter({ hasText: name }).click();
}
async function chooseSwitch(page: Page, choice: '不保存' | '取消') {
  const dialog = page.getByRole('alertdialog', { name: '保存当前视频制作记录？', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: choice, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test('local records reopen without a file picker and new/discard retain previous generation history', async () => {
  test.setTimeout(180000);
  const root = mkdtempSync(join(tmpdir(), 'mk-record-open-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const mediaRoot = join(root, 'media');
  db.put('preference', 'media-root', { value: mediaRoot });
  const archiveId = randomUUID();
  const input = {
    ...structuredClone(DEFAULT_H3_INPUT),
    archiveId,
    prompt: '以前制作的动作视频',
    storyboard: emptyStoryboard(randomUUID()),
  };
  const media = new MediaStore(db, mediaRoot);
  const source = await createFrameFixture({ directory: root, kind: 'cfr', audio: false });
  const file = await media.importFile(source, { tool: 'h3-video', productionId: archiveId });
  const jobId = randomUUID();
  const resultId = randomUUID();
  db.put('job', jobId, {
    projectId: 'h3-tool',
    status: 'succeeded',
    resultIds: [resultId],
    sourceRevision: 0,
    correlationId: randomUUID(),
    followUpStoppedAt: new Date().toISOString(),
    snapshot: {
      tool: { kind: 'h3-video', input, media: [] },
      prompt: input.prompt,
      prompts: { zh: input.prompt, en: '', submitLanguage: 'zh', syncState: 'synced' },
      references: [],
      description: '本地历史',
      videoSpec: { width: 160, height: 90, fps: 24, aspectRatio: '16:9' },
      mode: 'T2VA',
      seed: 42,
      plannedSeconds: 5,
    },
  });
  db.put(
    'result',
    resultId,
    {
      jobId,
      projectId: 'h3-tool',
      fileId: file.id,
      info: {
        width: 160,
        height: 90,
        fps: 24,
        durationSeconds: 1,
        videoCodec: 'h264',
        hasAudio: false,
      },
    },
    0,
    jobId,
  );
  db.put('h3_video_archive', archiveId, { name: '以前的视频', input });
  db.close();
  const application = await launchDesktop(root);
  try {
    const page = await openPage(application);
    await chooseRecord(page, '以前的视频');
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await expect(prompt).toHaveText(input.prompt);
    await expect(
      page.getByRole('button', { name: `预览历史视频 ${jobId}`, exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        page
          .locator('.h3-tool-output video')
          .first()
          .evaluate((video: HTMLVideoElement) => video.readyState)
          .catch(() => 0),
      )
      .toBeGreaterThan(0);
    await prompt.fill('尚未保存的修改');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await chooseSwitch(page, '取消');
    await expect(prompt).toHaveText('尚未保存的修改');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await chooseSwitch(page, '不保存');
    await expect(prompt).toHaveText('');
    await chooseRecord(page, '以前的视频');
    await expect(prompt).toHaveText(input.prompt);
    await expect(
      page.getByRole('button', { name: `预览历史视频 ${jobId}`, exact: true }),
    ).toBeVisible();
    expect(await getNativeDialogCalls(application)).toHaveLength(0);
    const records = await page.evaluate(async () => {
      const response = await window.studio.videoRecords.list();
      if (!response.ok) throw new Error(response.error.message);
      return response.value;
    });
    expect(records.filter((record) => record.id === archiveId)).toHaveLength(1);
  } finally {
    await closeDesktop(application);
    const checked = openDatabase(join(root, 'studio.sqlite'));
    expect(checked.get('job', jobId)).toBeDefined();
    expect(checked.get('result', resultId)).toBeDefined();
    expect(existsSync(join(file.root, file.relativePath))).toBe(true);
    checked.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('save and open use local records without import or export controls', async () => {
  test.setTimeout(180000);
  const root = mkdtempSync(join(tmpdir(), 'mk-record-portable-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  db.put('preference', 'media-root', { value: join(root, 'media') });
  db.close();
  const application = await launchDesktop(root);
  try {
    const page = await openPage(application);
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await prompt.fill('可以重新打开的制作输入');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const naming = page.getByRole('dialog', { name: '保存视频制作记录', exact: true });
    await naming.getByLabel('记录名称', { exact: true }).fill('本地保存的制作');
    await naming.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByLabel('视频制作记录状态', { exact: true })).toContainText('已保存');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await expect(prompt).toHaveText('');
    await chooseRecord(page, '本地保存的制作');
    await expect(prompt).toHaveText('可以重新打开的制作输入');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    const actions = page.locator('.video-record-actions');
    await expect(actions.getByRole('button')).toHaveText(['新建', '打开', '保存']);
    expect(await getNativeDialogCalls(application)).toHaveLength(0);
  } finally {
    await closeDesktop(application);
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('storyboard-only drafts reopen and whole-record deletion resets the current draft without recreating it', async () => {
  test.setTimeout(180000);
  const root = mkdtempSync(join(tmpdir(), 'mk-record-delete-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  db.put('preference', 'media-root', { value: join(root, 'media') });
  const remainingId = randomUUID();
  db.put('h3_video_archive', remainingId, {
    name: '另一条制作',
    input: {
      ...DEFAULT_H3_INPUT,
      archiveId: remainingId,
      prompt: '保留的提示词',
      storyboard: emptyStoryboard(randomUUID()),
    },
  });
  db.close();
  const application = await launchDesktop(root);
  try {
    const page = await openPage(application);
    const viewTabs = page.getByRole('tablist', { name: '生成结果视图' });
    await viewTabs.getByRole('tab', { name: '分镜图', exact: true }).click();
    await page.getByLabel('中文分镜图提示词', { exact: true }).fill('只编辑分镜的草稿');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await chooseSwitch(page, '不保存');
    await chooseRecord(page, '未命名视频');
    await viewTabs.getByRole('tab', { name: '分镜图', exact: true }).click();
    await expect(page.getByLabel('中文分镜图提示词', { exact: true })).toHaveText(
      '只编辑分镜的草稿',
    );
    const removedId = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!).input.archiveId as string,
      VIDEO_RECORD_DRAFT_KEY,
    );

    await page.getByRole('button', { name: '打开', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '打开制作记录', exact: true });
    const remove = picker.getByRole('button', { name: '删除制作记录 未命名视频', exact: true });
    await remove.click();
    const confirmation = page.getByRole('alertdialog', { name: '删除视频制作记录', exact: true });
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await expect(remove).toBeEnabled();
    await remove.click();
    await confirmation.getByRole('button', { name: '删除全部资料', exact: true }).click();
    await expect(remove).toHaveCount(0);
    await picker.getByRole('button', { name: '关闭打开制作记录', exact: true }).click();
    await expect(page.getByLabel('视频提示词', { exact: true })).toHaveText('');
    await expect
      .poll(() =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key)!).input.archiveId,
          VIDEO_RECORD_DRAFT_KEY,
        ),
      )
      .not.toBe(removedId);

    // 再次打开会等待当前草稿落盘，也能发现删除后旧自动保存是否错误地复活了记录。
    await page.getByRole('button', { name: '打开', exact: true }).click();
    await expect(picker.locator('.video-record-item')).toHaveCount(1);
    await picker.locator('.video-record-item').filter({ hasText: '另一条制作' }).click();
    await expect(page.getByLabel('视频提示词', { exact: true })).toHaveText('保留的提示词');
    const records = await page.evaluate(async () => {
      const response = await window.studio.videoRecords.list();
      if (!response.ok) throw new Error(response.error.message);
      return response.value;
    });
    expect(records.some((record) => record.id === removedId)).toBe(false);
    expect(records.some((record) => record.id === remainingId)).toBe(true);
  } finally {
    await closeDesktop(application);
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
