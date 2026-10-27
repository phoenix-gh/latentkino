import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { WorkflowService } from '../../src/features/workflows/service';

const SCREENSHOT_DIRECTORY = join(tmpdir(), 'mk-image-creation-unified-20261027');

test('shared editing embeds the image creator beside a usable asset list and retains autosaved drafts', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    await mkdir(SCREENSHOT_DIRECTORY, { recursive: true });
    fixture.db.put('comfy_service', 'shared-editor-image-service', {
      name: 'Shared editor mock',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      enabled: true,
    });
    const workflow = new WorkflowService(fixture.db).save({
      name: 'Shared editor image workflow',
      serviceId: 'shared-editor-image-service',
      outputType: 'image',
      template: { '1': { class_type: 'SaveImage', inputs: {} } },
      mappings: [],
      outputNodes: ['1'],
    });
    fixture.projects.save({ ...fixture.project, imageWorkflowId: workflow.id });
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '共享女孩',
      brief: '红衣女孩',
      design: 'Original visual description',
      prompt: 'Original portrait',
    });
    const firstImage = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const latestImage = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/character.png'),
    );
    fixture.assets.save({ ...asset, adoptedVersionId: firstImage.id });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 共享女孩', exact: true }).click();
      const imageCreation = page.getByRole('region', { name: '图片创作', exact: true });
      const editor = imageCreation.getByRole('complementary', {
        name: '共享素材编辑',
        exact: true,
      });
      const composer = editor.locator('.image-description-composer');
      const description = composer.getByLabel('画面描述', { exact: true });
      await expect(imageCreation).toBeVisible();
      await expect(page.getByRole('dialog', { name: '图片创作', exact: true })).toHaveCount(0);
      await expect(page.locator('.ea-layout > .image-creation-editor')).toHaveCount(1);
      const header = imageCreation.locator('.image-creation-editor-heading');
      await expect(header.getByText('共享女孩', { exact: true })).toBeVisible();
      await expect(header.getByText('角色', { exact: true })).toBeVisible();
      await expect(header.getByText('已自动保存', { exact: true })).toBeVisible();
      await expect(imageCreation.getByLabel('素材名称', { exact: true })).toHaveCount(0);
      await expect(imageCreation.getByLabel('类型', { exact: true })).toHaveCount(0);
      await expect(description).toHaveText('Original visual description');
      await expect(editor.getByRole('tab', { name: /参考图片|素材设定/ })).toHaveCount(0);
      await expect(editor.locator('.ea-versions')).toHaveCount(0);
      await expect(
        editor.getByRole('button', { name: /保存素材|预览最终提示词|线上 API/ }),
      ).toHaveCount(0);
      await expect(editor.getByLabel('图片提示词', { exact: true })).toHaveCount(0);
      await expect(composer.getByLabel('图片模型', { exact: true })).toHaveAttribute(
        'data-value',
        'workflow:' + workflow.id,
      );
      await expect(composer.getByLabel('图片尺寸', { exact: true })).toBeVisible();
      await expect(
        composer.getByLabel('图片模型', { exact: true }).locator('[data-slot=select-value]'),
      ).toHaveText(workflow.name);
      await expect(
        composer.getByLabel('图片尺寸', { exact: true }).locator('[data-slot=select-value]'),
      ).toHaveText('1:1');
      await expect(composer.locator('.image-description-options label')).toHaveCount(0);
      await composer.getByLabel('图片尺寸', { exact: true }).click();
      await expect(
        page.getByRole('option', { name: '3:2 照片打印 · 1536 × 1024', exact: true }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(composer.getByRole('button', { name: '扩写', exact: true })).toBeVisible();
      await expect(composer.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
      await expect(editor.locator('.image-stage img')).toHaveAttribute(
        'src',
        new RegExp(latestImage.fileId),
      );
      await expect(
        editor.locator('.image-output > .image-result-tools').first().locator('h3'),
      ).toHaveCount(0);
      const previewLayout = await editor.locator('.image-stage').evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const image = element.querySelector('img')!;
        return { ratio: bounds.width / bounds.height, fit: getComputedStyle(image).objectFit };
      });
      expect(previewLayout.ratio).toBeCloseTo(16 / 9, 2);
      expect(previewLayout.fit).toBe('contain');
      await editor.getByRole('button', { name: '采纳', exact: true }).click();
      await expect(
        editor.locator('.image-asset-actions').getByText('已采纳', { exact: true }),
      ).toBeVisible();
      for (const width of [1920, 1280, 900, 700]) {
        await page.setViewportSize({ width, height: 1000 });
        const stage = await editor.locator('.image-stage').boundingBox();
        expect(stage!.width / stage!.height).toBeCloseTo(16 / 9, 2);
        await description.fill('Changed shared visual description at ' + width);
        await expect(header.getByText(/\d+ 秒后自动保存|已自动保存/)).toBeVisible();
        await composer.getByRole('button', { name: '生成', exact: true }).scrollIntoViewIfNeeded();
        await expect(composer.getByLabel('图片模型', { exact: true })).toBeVisible();
        await expect(composer.getByLabel('图片尺寸', { exact: true })).toBeVisible();
        await expect(composer.getByRole('button', { name: '生成', exact: true })).toBeInViewport();
        expect(
          await page
            .locator('.main-workspace')
            .evaluate((element) => element.scrollWidth <= element.clientWidth),
        ).toBe(true);
        const bounds = await imageCreation.boundingBox();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width + 1);
        if (width > 760) expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(1001);
        await page.screenshot({
          path: join(SCREENSHOT_DIRECTORY, 'shared-image-creation-light-' + width + '.png'),
        });
      }
      await page.setViewportSize({ width: 1920, height: 1000 });
      await description.fill('Changed shared visual description');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(imageCreation).toHaveCount(0);
      await page.getByRole('button', { name: '素材操作 共享女孩', exact: true }).click();
      await page.getByRole('menuitem', { name: '生成参考图', exact: true }).click();
      await expect(imageCreation).toBeVisible();
      await expect(description).toHaveText('Changed shared visual description');
      await application.evaluate(
        ({ ipcMain }, identifiers) => {
          const original = (ipcMain as any)._invokeHandlers.get('studio:request');
          ipcMain.removeHandler('studio:request');
          ipcMain.handle('studio:request', async (event, method, input) => {
            if (method === 'jobs.generateAsset') {
              (globalThis as any).sharedGenerationInput = input;
              const job = {
                id: 'shared-editor-job',
                assetId: identifiers.assetId,
                projectId: identifiers.projectId,
                revision: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                status: 'queued',
                snapshot: { prompt: 'Compiled shared image prompt' },
                resultIds: [],
              };
              (globalThis as any).sharedEditorJob = job;
              return { ok: true, value: job };
            }
            const result = await original(event, method, input);
            if (method === 'assets.list' && result.ok && (globalThis as any).sharedEditorJob)
              result.value.jobs.push((globalThis as any).sharedEditorJob);
            return result;
          });
        },
        { assetId: asset.id, projectId: fixture.project.id },
      );
      await composer.getByRole('button', { name: '生成', exact: true }).click();
      await expect(composer.getByRole('button', { name: '生成中…', exact: true })).toBeDisabled();
      await expect(editor.getByText('排队中', { exact: true })).toBeVisible();
      expect(
        await application.evaluate(() => (globalThis as any).sharedGenerationInput),
      ).toMatchObject({
        assetId: asset.id,
        draftRevision: expect.any(Number),
      });
      await application.evaluate(() => {
        const job = (globalThis as any).sharedEditorJob;
        job.status = 'failed';
        job.error = '图片服务暂不可用';
        job.revision++;
      });
      await expect(composer.getByRole('button', { name: '生成', exact: true })).toBeEnabled();
      await expect(description).toHaveText('Changed shared visual description');
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await page.getByRole('button', { name: '外观设置', exact: true }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 共享女孩', exact: true }).click();
      await page.screenshot({
        path: join(SCREENSHOT_DIRECTORY, 'shared-image-creation-dark-1920.png'),
      });
      const lastEdit = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, asset.id);
      expect(lastEdit.content.design).toBe('Changed shared visual description');
      expect(fixture.db.require<typeof asset>('asset', asset.id)).toMatchObject({
        design: 'Original visual description',
        prompt: 'Original portrait',
        adoptedVersionId: latestImage.id,
      });
      expect(pageErrors).toEqual([]);
    } finally {
      await application.close();
    }
  }));
