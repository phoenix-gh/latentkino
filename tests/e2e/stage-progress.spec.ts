import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
// 步骤可以随意跳转，确认状态不再代表进度，步骤栏只显示编号和当前步骤，不显示完成钩子。
test('步骤栏不显示完成钩子，即使段落都已采用', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    f.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        continuousPlanned: true,
        adoptedResultId: 'adopted',
        adoptedSelection: { resultId: 'adopted', inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const nav = page.locator('.stage-nav');
      await expect(nav.getByRole('button', { name: '视频生成', exact: true })).toBeVisible();
      await expect(nav.locator('.step-check')).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
