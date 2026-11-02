import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { SettingsService } from '../../src/features/settings/service';
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
test('upload and image creation retain candidates across window close and save a version only once', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    f.projects.save({ ...f.project, style: '清透水彩，柔和色彩' });
    let submissions = 0,
      submitted = '';
    let finishGeneration: (() => void) | undefined;
    const server = createServer(async (req, res) => {
      submissions++;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      submitted = JSON.parse(raw).prompt;
      res.setHeader('Content-Type', 'application/json');
      await new Promise<void>((resolve) => {
        finishGeneration = resolve;
      });
      res.end(JSON.stringify({ data: [{ b64_json: png }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const provider = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    }).saveProvider({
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
      await queueOpenDialog(app, { canceled: true });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(0);
      const path = join(f.root, '已有角色.png');
      await writeFile(path, Buffer.from(png, 'base64'));
      await queueOpenDialog(app, { paths: [path] });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(1);
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      const imageCreation = page.getByRole('region', { name: '图片创作', exact: true });
      const composer = imageCreation.locator('.image-description-composer');
      await expect(
        imageCreation.getByRole('button', { name: '线上 API', exact: true }),
      ).toHaveCount(0);
      await selectOption(composer.getByLabel('图片模型', { exact: true }), 'manual');
      await selectOption(imageCreation.getByLabel('API 服务', { exact: true }), provider.id);
      await imageCreation.getByLabel('自定义图片模型', { exact: true }).fill('manual-image-model');
      await page.getByLabel('素材名称', { exact: true }).fill('雨夜街道');
      await selectOption(page.getByLabel('类型', { exact: true }), 'scene');
      await page.getByLabel('画面描述', { exact: true }).fill('霓虹灯映照雨中的街道，电影画面');
      await page.getByRole('button', { name: '编辑素材 已有角色', exact: true }).click();
      await expect(page.locator('.ea-layout > .image-creation-editor')).toHaveCount(1);
      await expect(imageCreation.getByLabel('类型', { exact: true })).toHaveCount(0);
      await expect(
        imageCreation
          .locator('.image-creation-editor-heading')
          .getByText('已有角色', { exact: true }),
      ).toBeVisible();
      // 有未存入的新建草稿时先询问；按 Esc 关闭视为继续，不丢弃草稿。
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      const unfinished = page.getByRole('alertdialog', { name: '未完成的创作' });
      await expect(unfinished).toBeVisible();
      await expect(unfinished.getByRole('button', { name: '继续上次的创作' })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(unfinished).toHaveCount(0);
      await expect(page.locator('.ea-layout > .image-creation-editor')).toHaveCount(1);
      await expect(page.getByLabel('画面描述', { exact: true })).toHaveText(
        '霓虹灯映照雨中的街道，电影画面',
      );
      await expect(
        imageCreation.getByRole('button', { name: '预览最终提示词', exact: true }),
      ).toHaveCount(0);
      const screenshotDirectory = join(tmpdir(), 'mk-image-creation-unified-20261027');
      await mkdir(screenshotDirectory, { recursive: true });
      await page.screenshot({ path: join(screenshotDirectory, 'standalone-image-creation.png') });
      await page.getByRole('button', { name: '生成', exact: true }).click();
      await expect.poll(() => submissions).toBe(1);
      const generatingButton = page.getByRole('button', { name: '生成中…', exact: true });
      await expect(generatingButton).toBeDisabled();
      await expect(generatingButton).toHaveAttribute('aria-busy', 'true');
      finishGeneration?.();
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect.poll(() => submissions).toBe(1);
      expect(submitted).toContain('霓虹灯映照雨中的街道，电影画面');
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await unfinished.getByRole('button', { name: '继续上次的创作' }).click();
      const generationDetails = imageCreation.locator('details').filter({ hasText: '生成详情' });
      await generationDetails.locator('summary').click();
      await expect(generationDetails).toContainText(submitted);
      await expect(page.getByRole('button', { name: '存入素材', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '存入素材', exact: true }).click();
      await expect(page.getByRole('button', { name: '已存入素材', exact: true })).toBeDisabled();
      // 存入素材后本次新建已完成，再次创作从空白开始，不带回上一张图的名称、描述和结果。
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect(unfinished).toHaveCount(0);
      await expect(page.getByLabel('素材名称', { exact: true })).toHaveValue('');
      await expect(page.getByLabel('画面描述', { exact: true })).toHaveText('');
      await expect(page.getByRole('button', { name: '已存入素材', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(page.locator('.asset-card')).toHaveCount(2);
      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect(unfinished).toHaveCount(0);
      await expect(page.getByLabel('素材名称', { exact: true })).toHaveValue('');
      await expect(page.getByRole('button', { name: '已存入素材', exact: true })).toHaveCount(0);
      // 未存入的草稿选择“新建”后丢弃内容，编辑器开着时也会回到空白。
      await page.getByLabel('素材名称', { exact: true }).fill('临时草稿');
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await unfinished.getByRole('button', { name: '新建' }).click();
      await expect(page.getByLabel('素材名称', { exact: true })).toHaveValue('');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      await expect(unfinished).toHaveCount(0);
      expect(submissions).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      finishGeneration?.();
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));
