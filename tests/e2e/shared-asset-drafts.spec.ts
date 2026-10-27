import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { AssetDraftService } from '../../src/features/assets/draft-service';
import type { AssetEditableContent, Job } from '../../src/shared/domain';

test('shared asset last edit survives reopening while adoption commits the matching generated snapshot', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '雨衣女孩',
      brief: '正式版红色雨衣',
      design: '正式美术设定',
      prompt: 'Official red raincoat',
    });
    const officialImage = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    fixture.assets.save({ ...asset, adoptedVersionId: officialImage.id });
    const generatedContent: AssetEditableContent = {
      name: '雨衣女孩',
      type: 'character',
      brief: '生成时的蓝色雨衣',
      design: '生成时的蓝色雨衣美术设定',
      prompt: 'Generated blue raincoat',
      promptFormat: 'complete',
      promptDesignRevision: 'generated-design',
      templateSelections: {
        design: 'builtin:asset:character:design:v1',
        imagePrompt: 'builtin:asset:character:imagePrompt:v1',
      },
    };
    const drafts = new AssetDraftService(fixture.db);
    drafts.save({ assetId: asset.id, expectedRevision: 0, content: generatedContent });
    const generatedJob = fixture.db.put(
      'job',
      randomUUID(),
      {
        assetId: asset.id,
        projectId: fixture.project.id,
        status: 'succeeded',
        correlationId: randomUUID(),
        sourceRevision: asset.revision,
        resultIds: [],
        snapshot: {
          assetContent: generatedContent,
          videoSpec: fixture.project.defaultSpec,
          prompt: 'Generated blue raincoat',
          prompts: {
            zh: 'Generated blue raincoat',
            en: '',
            submitLanguage: 'zh',
            syncState: 'synced',
          },
          description: '生成时的蓝色雨衣',
          references: [],
          plannedSeconds: 0,
          seed: 123,
        },
      },
      0,
      fixture.project.id,
    ).data as Job;
    const generatedImage = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/character.png'),
      generatedJob.id,
    );
    fixture.assets.create({
      projectId: fixture.project.id,
      type: 'prop',
      name: '备用雨伞',
      description: '用于切换素材',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 雨衣女孩', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      const design = editor.getByLabel('画面描述', { exact: true });
      await expect(editor.locator('.ea-versions')).toHaveCount(0);
      await expect(
        editor.getByRole('button', { name: /预览版本|设为默认版本|保存素材/ }),
      ).toHaveCount(0);
      await expect(editor.locator('.image-stage img')).toHaveAttribute(
        'src',
        new RegExp(generatedImage.fileId),
      );
      await expect(design).toHaveText(generatedContent.design!);
      await expect(editor.getByLabel('图片提示词', { exact: true })).toHaveCount(0);
      await editor.getByRole('button', { name: '扩写', exact: true }).click();
      const simpleDescription = page.getByRole('dialog', { name: '简单描述', exact: true });
      await expect(simpleDescription.getByLabel('简单描述', { exact: true })).toHaveValue(
        generatedContent.brief!,
      );
      await simpleDescription
        .getByLabel('简单描述', { exact: true })
        .fill('生成后继续编辑的绿色雨衣');
      await simpleDescription.getByRole('button', { name: '关闭简单描述', exact: true }).click();
      await design.fill('生成后继续编辑的绿色雨衣美术设定');
      await page.getByRole('button', { name: '编辑素材 备用雨伞', exact: true }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      await expect(page.locator('.ea-layout > .image-creation-editor')).toHaveCount(1);
      await page.getByRole('button', { name: '编辑素材 雨衣女孩', exact: true }).click();
      await expect(design).toHaveText('生成后继续编辑的绿色雨衣美术设定');
      await expect(
        page.locator('.image-creation-editor-heading').getByText('已自动保存', { exact: true }),
      ).toBeVisible();
      expect(fixture.db.require<typeof asset>('asset', asset.id)).toMatchObject({
        brief: '正式版红色雨衣',
        design: '正式美术设定',
        prompt: 'Official red raincoat',
        adoptedVersionId: officialImage.id,
      });

      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 雨衣女孩', exact: true }).click();
      await expect(design).toHaveText('生成后继续编辑的绿色雨衣美术设定');
      await editor.getByRole('button', { name: '采纳', exact: true }).click();
      await expect(
        editor.locator('.image-asset-actions').getByText('已采纳', { exact: true }),
      ).toBeVisible();
      expect(fixture.db.require<typeof asset>('asset', asset.id)).toMatchObject({
        ...generatedContent,
        adoptedVersionId: generatedImage.id,
      });
      await expect(design).toHaveText('生成后继续编辑的绿色雨衣美术设定');
      const lastEdit = drafts.get({ assetId: asset.id });
      expect(lastEdit.content).toMatchObject({
        brief: '生成后继续编辑的绿色雨衣',
        design: '生成后继续编辑的绿色雨衣美术设定',
        prompt: generatedContent.prompt,
      });
      expect(
        fixture.db.require<typeof generatedImage>('asset_version', generatedImage.id)
          .contentSnapshot,
      ).toEqual(generatedContent);

      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 雨衣女孩', exact: true }).click();
      await expect(
        editor.locator('.image-asset-actions').getByText('已采纳', { exact: true }),
      ).toBeVisible();
      await expect(design).toHaveText('生成后继续编辑的绿色雨衣美术设定');
    } finally {
      await application.close();
    }
  }));

test('late autosave responses preserve newer input and failed saves can be retried', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '草稿时序测试',
      brief: '正式描述',
      design: 'Official visual description',
      prompt: 'Official prompt',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 草稿时序测试', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      const description = editor.getByLabel('画面描述', { exact: true });
      await expect(description).toHaveText('Official visual description');
      await application.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        let firstSave = true;
        const delayedSave = new Promise<void>((release) => {
          (globalThis as any).releaseAssetDraftSave = release;
        });
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (method === 'assets.saveDraft') {
            if ((globalThis as any).failNextAssetDraftSave) {
              (globalThis as any).failNextAssetDraftSave = false;
              return {
                ok: false,
                error: { code: 'TEST_SAVE_FAILURE', message: '模拟保存失败，稍后可重试。' },
              };
            }
            if (firstSave) {
              firstSave = false;
              (globalThis as any).assetDraftSavePending = true;
              await delayedSave;
            }
          }
          return original(event, method, input);
        });
      });

      await description.fill('First autosave input');
      await expect
        .poll(
          () => application.evaluate(() => Boolean((globalThis as any).assetDraftSavePending)),
          { timeout: 15000 },
        )
        .toBe(true);
      // 首次写入未返回时继续输入，旧响应不能替换新文字；后续写入必须使用新的草稿修订号。
      await description.fill('Newer input while autosave is pending');
      await application.evaluate(() => (globalThis as any).releaseAssetDraftSave());
      await expect(description).toHaveText('Newer input while autosave is pending');
      await expect(
        page.locator('.image-creation-editor-heading').getByText('已自动保存', { exact: true }),
      ).toBeVisible({ timeout: 15000 });
      const latestDraft = await page.evaluate(async (assetId) => {
        const result = await window.studio.assets.getDraft({ assetId });
        if (!result.ok) throw Error(result.error.message);
        return result.value;
      }, asset.id);
      expect(latestDraft.content.design).toBe('Newer input while autosave is pending');

      await application.evaluate(() => {
        (globalThis as any).failNextAssetDraftSave = true;
      });
      await description.fill('Input preserved after failed autosave');
      await expect(
        page.locator('.image-creation-editor-heading').getByText('保存失败', { exact: true }),
      ).toBeVisible({ timeout: 15000 });
      await expect(description).toHaveText('Input preserved after failed autosave');
      expect(fixture.db.require<typeof asset>('asset', asset.id).prompt).toBe('Official prompt');
      await page
        .locator('.image-creation-editor-heading')
        .getByRole('button', { name: '重试保存', exact: true })
        .click();
      await expect(
        page.locator('.image-creation-editor-heading').getByText('已自动保存', { exact: true }),
      ).toBeVisible();
      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 草稿时序测试', exact: true }).click();
      await expect(description).toHaveText('Input preserved after failed autosave');
      expect(fixture.db.require<typeof asset>('asset', asset.id).prompt).toBe('Official prompt');
    } finally {
      await application.close();
    }
  }));
