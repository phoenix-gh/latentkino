import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('项目设置里删除当前项目：确认后项目消失并切到剩下的项目', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const other = f.projects.create({ name: '保留项目' });
    f.projects.rememberOpened(f.project.id);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const switcher = page.getByLabel('切换项目', { exact: true });
      await expect(switcher).toHaveAttribute('data-value', f.project.id);
      await page.getByRole('button', { name: '项目设置', exact: true }).click();
      const settings = page.getByRole('region', { name: '项目设置', exact: true });

      // 取消确认时什么都不删。
      await settings.getByRole('button', { name: '删除项目', exact: true }).click();
      const confirmation = page.getByRole('alertdialog', { name: '删除项目', exact: true });
      await expect(confirmation).toContainText('1 个视频');
      await confirmation.getByRole('button', { name: '取消', exact: true }).click();
      expect(f.projects.list()).toHaveLength(2);

      await settings.getByRole('button', { name: '删除项目', exact: true }).click();
      await confirmation.getByRole('button', { name: '删除', exact: true }).click();
      await expect(switcher).toHaveAttribute('data-value', other.id);
      expect(f.projects.list().map((project) => project.id)).toEqual([other.id]);
      expect(f.db.get('project', f.project.id)).toBeUndefined();
      expect(f.db.get('video', f.video.id)).toBeUndefined();
    } finally {
      await app.close();
    }
  }));
