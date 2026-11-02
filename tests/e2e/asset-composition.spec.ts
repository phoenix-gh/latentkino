import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';
import { AssetCompositionService } from '../../src/features/assets/compositions';
import type { Asset } from '../../src/shared/domain';

test('图片创作标题栏选择构图，管理窗口新增、复制和删除我的构图', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    const compositions = new AssetCompositionService(fixture.db);
    const legacy = compositions.save({ assetType: 'character', name: '旧构图', text: '旧的构图' });
    const used = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: '小雨',
      templateSelections: { composition: legacy.id },
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '创作图片', exact: true }).click();
      const editor = page.getByRole('region', { name: '图片创作', exact: true });
      const picker = editor.getByLabel('构图', { exact: true });
      await expect(picker).toContainText('构图：三视图（默认）');
      // 共享素材在项目未设置默认创作方案时使用“通用”，悬浮说明指出去项目设置选择。
      await expect(picker).toHaveAttribute('title', /方案：通用（项目未设置默认创作方案/);
      // 方案默认构图只在内置列表中出现一次，并标注“（默认）”。
      const labels = (await readSelectOptions(picker)).map((option) => option.label);
      expect(labels.filter((label) => label.includes('三视图'))).toEqual(['构图：三视图（默认）']);
      expect(labels).toContain('构图：无');

      // 内置构图只读，复制后另存为我的构图。
      await editor.getByRole('button', { name: '管理构图', exact: true }).click();
      const manager = page.getByRole('dialog', { name: '角色构图' });
      await expect(manager).toBeVisible();
      await manager.getByRole('button', { name: '三视图', exact: true }).click();
      await expect(manager.getByLabel('构图要求', { exact: true })).toHaveAttribute('readonly', '');
      await manager.getByRole('button', { name: '复制为新构图', exact: true }).click();
      await expect(manager.getByLabel('构图名称', { exact: true })).toHaveValue('三视图（副本）');
      await manager.getByLabel('构图名称', { exact: true }).fill('定妆图');
      await manager.getByLabel('构图要求', { exact: true }).fill('正面半身定妆照，标准光');
      await manager.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.getByText('已保存构图。')).toBeVisible();
      await expect(manager.getByRole('button', { name: '定妆图', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // 删除在用构图先确认，确认后引用它的素材改为“无”。
      await manager.getByRole('button', { name: '旧构图', exact: true }).click();
      await manager.getByRole('button', { name: '删除', exact: true }).click();
      const confirm = page.getByRole('alertdialog', { name: '删除构图' });
      await expect(confirm).toContainText('有 1 个素材正在使用“旧构图”');
      await confirm.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByText('已删除构图。')).toBeVisible();
      await expect(manager.getByRole('button', { name: '旧构图', exact: true })).toHaveCount(0);
      expect(fixture.db.require<Asset>('asset', used.id).templateSelections?.composition).toBe(
        'none',
      );
      await page.getByRole('button', { name: '关闭角色构图', exact: true }).click();
      await expect(manager).toHaveCount(0);

      const draftKey = `image-creation-draft:${fixture.project.id}:new`;
      const draftComposition = () =>
        page.evaluate(
          (key) => JSON.parse(localStorage.getItem(key) ?? '{}').templateSelections?.composition,
          draftKey,
        );
      const assembled = (composition: string) =>
        page.evaluate(
          async ({ projectId, composition: selected }) =>
            (window as any).studio.authoring.generateImageCreationStage({
              projectId,
              assetType: 'character',
              name: '小晴',
              stage: 'imagePrompt',
              design: '短发，黄色雨衣',
              templateSelections: { composition: selected },
            }),
          { projectId: fixture.project.id, composition },
        );

      await selectOption(picker, { label: '构图：定妆图' });
      await expect(picker).toContainText('构图：定妆图');
      await expect.poll(draftComposition).toMatch(/^custom:composition:/);
      const custom = await assembled(await draftComposition());
      expect(custom.value.text).toContain('正面半身定妆照，标准光');

      await selectOption(picker, { label: '构图：无' });
      await expect.poll(draftComposition).toBe('none');
      const none = await assembled('none');
      expect(none.value.text).not.toContain('三视图');
      expect(none.value.text).not.toContain('定妆照');

      // “模板”弹窗只保留美术设计模板。
      await editor.getByRole('button', { name: '模板工具', exact: true }).click();
      const templates = page.getByRole('dialog', { name: '图片创作模板' });
      await expect(templates.getByText('美术设计模板', { exact: true })).toBeVisible();
      await expect(templates.getByText('图片提示词模板', { exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
