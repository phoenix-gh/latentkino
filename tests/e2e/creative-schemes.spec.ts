import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('创作方案可以复制并管理，工具和模型适配只有固定模板', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(210000);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await expect(page.getByRole('tab', { name: '创作方案', exact: true })).toBeVisible();
      await selectOption(page.getByLabel('创作方案', { exact: true }), 'builtin:scheme:ad');
      const templateList = page.getByRole('navigation', { name: '提示词模板列表' });
      await expect(
        templateList.locator('section').first().locator('button span:first-child'),
      ).toHaveText(['故事脚本', '素材方案', '分镜设计', '分镜图片提示词']);
      await expect(
        templateList.getByRole('button', { name: '故事脚本', exact: true }),
      ).toBeVisible();
      await expect(templateList.getByRole('button', { name: '创意展开', exact: true })).toHaveCount(
        0,
      );
      await templateList.getByRole('button', { name: '持续镜头制作', exact: true }).click();
      await expect(
        templateList.locator('section').first().locator('button span:first-child'),
      ).toHaveText([
        '创意展开',
        '拆分生成计划',
        '起始画面提示词（可选）',
        '首段视频提示词',
        '续接视频提示词',
      ]);
      await expect(
        templateList.getByRole('button', { name: '创意展开', exact: true }),
      ).toBeVisible();
      await expect(templateList.getByRole('button', { name: '故事脚本', exact: true })).toHaveCount(
        0,
      );
      await templateList.getByRole('button', { name: '角色美术设计', exact: true }).click();
      await expect(page.getByRole('heading', { name: '角色美术设计', exact: true })).toBeVisible();
      await templateList.getByRole('button', { name: '多分镜制作', exact: true }).click();
      await expect(page.getByRole('heading', { name: '角色美术设计', exact: true })).toBeVisible();
      await expect(templateList.getByText('代言人 / 模特设定（广告）')).toHaveCount(0);
      await selectOption(page.getByLabel('创作方案', { exact: true }), 'builtin:scheme:general');
      await expect(
        templateList.getByRole('button', { name: '角色美术设计', exact: true }),
      ).toBeVisible();
      await page
        .getByRole('navigation', { name: '提示词模板列表' })
        .getByRole('button', { name: '故事脚本', exact: true })
        .click();
      await page.getByLabel('系统提示词模板').fill('原方案的规则');
      await templateList.getByRole('button', { name: '持续镜头制作', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      await expect(page.getByLabel('系统提示词模板')).toHaveValue('原方案的规则');
      await expect(templateList.getByRole('button', { name: '多分镜制作' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('button', { name: '新建方案', exact: true }).click();
      const create = page.getByRole('dialog', { name: '新建创作方案' });
      await create.getByLabel('方案名称').fill('我的方案');
      await create.getByRole('button', { name: '创建方案', exact: true }).click();
      await expect(create).toHaveCount(0);
      await expect(page.getByLabel('创作方案', { exact: true })).toHaveAttribute(
        'data-value',
        /custom:scheme:/,
      );
      const createdId = (await page
        .getByLabel('创作方案', { exact: true })
        .getAttribute('data-value'))!;
      await page
        .getByRole('navigation', { name: '提示词模板列表' })
        .getByRole('button', { name: '故事脚本', exact: true })
        .click();
      await expect(page.getByLabel('系统提示词模板')).toHaveValue('原方案的规则');
      await page.getByLabel('系统提示词模板').fill('独立方案的规则');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.getByRole('button', { name: '重命名方案' }).click();
      const rename = page.getByRole('dialog', { name: '重命名创作方案' });
      await rename.getByLabel('方案名称').fill('新的方案名');
      await rename.getByRole('button', { name: '保存名称' }).click();
      await expect(page.getByLabel('创作方案', { exact: true })).toContainText('新的方案名');
      await page.setViewportSize({ width: 1500, height: 950 });
      const templateFill = await page.locator('.prompt-template-editor').evaluate((editor) => {
        const textarea = editor.querySelector<HTMLTextAreaElement>('textarea:not([hidden])');
        const footer = editor.querySelector<HTMLElement>('.modal-actions');
        return footer!.getBoundingClientRect().top - textarea!.getBoundingClientRect().bottom;
      });
      expect(templateFill).toBeGreaterThanOrEqual(0);
      expect(templateFill).toBeLessThan(25);
      await page.screenshot({ path: '.cache/creative-schemes-desktop.png' });
      await page.setViewportSize({ width: 1000, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      await page.screenshot({ path: '.cache/creative-schemes-narrow.png' });
      await page.setViewportSize({ width: 1500, height: 950 });
      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      await page
        .getByRole('region', { name: '项目设置', exact: true })
        .getByRole('tab', { name: '生成方案', exact: true })
        .click();
      await selectOption(page.getByLabel('默认创作方案'), createdId);
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const result = await page.evaluate(() => window.studio.projects.list());
          return result.ok ? result.value[0].creativeSchemeId : undefined;
        })
        .toBe(createdId);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await selectOption(page.getByLabel('创作方案', { exact: true }), createdId);
      await page.getByRole('button', { name: '删除方案' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '确认' }).click();
      await expect(page.getByText(/此方案正在被项目或视频使用/)).toBeVisible();
      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      await page
        .getByRole('region', { name: '项目设置', exact: true })
        .getByRole('tab', { name: '生成方案', exact: true })
        .click();
      await selectOption(page.getByLabel('默认创作方案'), '');
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect
        .poll(async () => {
          const result = await page.evaluate(() => window.studio.projects.list());
          return result.ok ? result.value[0].creativeSchemeId : undefined;
        })
        .toBeFalsy();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await selectOption(page.getByLabel('创作方案', { exact: true }), createdId);
      await page.getByRole('tab', { name: '模型适配' }).click();
      await expect(page.getByRole('button', { name: '新建方案' })).toHaveCount(0);
      await page.getByRole('tab', { name: '工具' }).click();
      await expect(page.getByRole('button', { name: '新建方案' })).toHaveCount(0);
      await page.getByRole('tab', { name: '提示词片段', exact: true }).click();
      const fragmentFill = await page.locator('.prompt-fragment-editor').evaluate((editor) => {
        const textarea = editor.querySelector<HTMLTextAreaElement>('textarea');
        const footer = editor.querySelector<HTMLElement>('.modal-actions');
        return footer!.getBoundingClientRect().top - textarea!.getBoundingClientRect().bottom;
      });
      expect(fragmentFill).toBeGreaterThanOrEqual(0);
      expect(fragmentFill).toBeLessThan(25);
      await expect(page.getByLabel('片段名称', { exact: true })).toBeVisible();
      await expect(page.getByText('占位符示例场景')).toHaveCount(0);
      await expect(page.getByText('标签和说明（可选）')).toHaveCount(0);
      await page.getByLabel('片段名称', { exact: true }).fill('尚未保存的片段');
      await page.getByRole('tab', { name: '创作方案' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '取消', exact: true })
        .click();
      await expect(page.getByLabel('片段名称', { exact: true })).toHaveValue('尚未保存的片段');
      await page.getByLabel('片段正文', { exact: true }).fill('柔和的电影光线');
      await page.getByRole('button', { name: '保存片段', exact: true }).click();
      await expect(
        page.getByRole('heading', { name: '尚未保存的片段', exact: true }),
      ).toBeVisible();
      await expect(page.getByLabel('片段名称', { exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '复制片段', exact: true }).click();
      await expect(page.getByLabel('片段名称', { exact: true })).toHaveValue('尚未保存的片段 副本');
      await expect(page.getByLabel('片段正文', { exact: true })).toHaveValue('柔和的电影光线');
      await page.getByRole('tab', { name: '创作方案' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await page.getByRole('button', { name: '删除方案' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '确认' }).click();
      await expect(page.getByLabel('创作方案', { exact: true })).not.toContainText('新的方案名');
    } finally {
      await app.close();
    }
  }));
