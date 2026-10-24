import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
test('upload and image creation retain candidates across window close and save a version only once', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    f.projects.save({ ...f.project, style: '清透水彩，柔和色彩' });
    let submissions = 0,
      submitted = '';
    const server = createServer(async (req, res) => {
      submissions++;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      submitted = JSON.parse(raw).prompt;
      res.setHeader('Content-Type', 'application/json');
      setTimeout(() => res.end(JSON.stringify({ data: [{ b64_json: png }] })), 200);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    new SettingsService(f.db, f.assets.media.root, { get: () => '', set: () => {} }).saveProvider({
      name: '本地图片 API',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      headers: [],
      models: [],
      enabled: true,
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow(),
        errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await app.evaluate(({ dialog }) => {
        dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
      });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(0);
      const path = join(f.root, '已有角色.png');
      await writeFile(path, Buffer.from(png, 'base64'));
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, path);
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(1);
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await page.getByRole('button', { name: '线上 API', exact: true }).click();
      await page.getByLabel('素材名称', { exact: true }).fill('雨夜街道');
      await page.getByLabel('类型', { exact: true }).selectOption('scene');
      await page.getByLabel('画面描述', { exact: true }).fill('霓虹灯映照雨中的街道，电影画面');
      await page.getByRole('button', { name: '关闭图片创作', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect(page.getByLabel('画面描述', { exact: true })).toHaveValue(
        '霓虹灯映照雨中的街道，电影画面',
      );
      await page.getByRole('button', { name: '预览最终提示词', exact: true }).click();
      const final = await page
        .getByRole('dialog', { name: '最终图片提示词', exact: true })
        .locator('pre')
        .innerText();
      expect(final).toContain('风格：清透水彩，柔和色彩');
      expect(final).toContain('目的：制作场景参考图');
      expect(final).toContain('图片提示词：霓虹灯映照雨中的街道，电影画面');
      await page.getByRole('button', { name: '关闭最终图片提示词', exact: true }).click();
      await page.screenshot({ path: resolve('.cache/image-creation-window.png') });
      await page.getByRole('button', { name: '生成图片', exact: true }).click();
      await page.getByRole('button', { name: '关闭图片创作', exact: true }).click();
      await expect.poll(() => submissions).toBe(1);
      expect(submitted).toBe(final);
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await page.getByRole('button', { name: '本次提交提示词', exact: true }).click();
      await expect(
        page.getByRole('dialog', { name: '本次提交提示词', exact: true }).locator('pre'),
      ).toHaveText(final);
      await page.getByRole('button', { name: '关闭本次提交提示词', exact: true }).click();
      await expect(page.getByRole('button', { name: '存入素材', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '存入素材', exact: true }).click();
      await expect(page.getByRole('button', { name: '已存入素材', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: '关闭图片创作', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(2);
      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect(page.getByRole('button', { name: '已存入素材', exact: true })).toBeDisabled();
      expect(submissions).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
