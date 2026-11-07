import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('角色特点在编辑页填写后直接保存到正式素材，重新打开仍在；场景没有这个输入框', async () =>
  withContinuousFixture(async (fixture) => {
    const character = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'character',
      name: 'Sam',
      brief: '戴圆框眼镜的爸爸',
    });
    fixture.assets.create({
      projectId: fixture.project.id,
      type: 'scene',
      name: '厨房',
      description: '明亮的家庭厨房',
    });
    const application = await launchDesktop(fixture.root);
    try {
      const page = await application.firstWindow();
      await page.setViewportSize({ width: 1920, height: 1000 });
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 Sam', exact: true }).click();
      const editor = page.getByRole('complementary', { name: '共享素材编辑' });
      const traits = editor.getByLabel('角色特点', { exact: true });
      await traits.fill('性格：耐心、爱开玩笑\n声音：温和的成年男声，语速慢');
      await traits.blur();
      await expect
        .poll(() => fixture.db.require<{ traits?: string }>('asset', character.id).traits)
        .toBe('性格：耐心、爱开玩笑\n声音：温和的成年男声，语速慢');

      await page.getByRole('button', { name: '编辑素材 厨房', exact: true }).click();
      await expect(editor.getByLabel('角色特点', { exact: true })).toHaveCount(0);

      await page.reload();
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await page.getByRole('button', { name: '编辑素材 Sam', exact: true }).click();
      await expect(traits).toHaveValue('性格：耐心、爱开玩笑\n声音：温和的成年男声，语速慢');
      // 角色特点不进草稿：简单描述和正式素材的其他内容都没变。
      expect(fixture.db.require<{ brief?: string }>('asset', character.id).brief).toBe(
        '戴圆框眼镜的爸爸',
      );
    } finally {
      await application.close();
    }
  }));
