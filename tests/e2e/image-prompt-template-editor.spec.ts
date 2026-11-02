import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

/** 图片提示词整段直接发给图片模型，编辑器只有一个正文框，没有“系统提示词 / 任务提示词”之分。 */
test('图片提示词模板只有一个正文框，文字环节仍分两节', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await selectOption(
        page.getByLabel('创作方案', { exact: true }),
        'builtin:scheme:adventure-serial',
      );
      const templateList = page.getByRole('navigation', { name: '提示词模板列表' });
      await templateList.getByRole('button', { name: '角色参考图', exact: true }).click();
      const body = page.getByLabel('图片提示词模板');
      await expect(body).toBeVisible();
      await expect(body).toHaveValue(/^角色参考图，外形严格按照下方美术设定/);
      await expect(body).toHaveValue(/画幅：\{\{image_size\}\}/);
      await expect(page.getByRole('tab', { name: '系统提示词', exact: true })).toHaveCount(0);
      await expect(page.getByRole('tab', { name: '任务提示词', exact: true })).toHaveCount(0);

      await body.fill('只画一个角色\n\n美术设定：{{asset_design}}');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(
        page.locator('.prompt-template-badges').getByText('已修改', { exact: true }),
      ).toBeVisible();
      await templateList.getByRole('button', { name: '故事脚本', exact: true }).click();
      await expect(page.getByLabel('系统提示词模板')).toBeVisible();
      await expect(page.getByRole('tab', { name: '任务提示词', exact: true })).toBeVisible();
      // 保存后列表项名称会带上“已修改”标记。
      await templateList.getByRole('button', { name: /^角色参考图/ }).click();
      await expect(page.getByLabel('图片提示词模板')).toHaveValue(
        '只画一个角色\n\n美术设定：{{asset_design}}',
      );
    } finally {
      await app.close();
    }
  }));
