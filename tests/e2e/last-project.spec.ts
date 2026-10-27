import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('reopening the application restores the last selected project', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const second = f.projects.create({ name: '最后制作的项目' });
    let app = await launchDesktop(f.root);
    try {
      let page = await app.firstWindow();
      await expect(page.getByLabel('切换项目', { exact: true })).toHaveAttribute(
        'data-value',
        f.project.id,
      );
      await selectOption(page.getByLabel('切换项目', { exact: true }), second.id);
      await expect
        .poll(async () =>
          page.evaluate(async () => {
            const value = await window.studio.projects.lastOpened();
            return value.ok ? value.value.projectId : undefined;
          }),
        )
        .toBe(second.id);
      await app.close();
      app = await launchDesktop(f.root);
      page = await app.firstWindow();
      await expect(page.getByLabel('切换项目', { exact: true })).toHaveAttribute(
        'data-value',
        second.id,
      );
    } finally {
      await app.close();
    }
  }));
