import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import type { Job } from '../../src/shared/domain';

test('task drawer cancels a running task and all remaining tasks across pages', async () =>
  withContinuousFixture(async (fixture) => {
    const taskIds = Array.from({ length: 55 }, () => randomUUID());
    for (let index = 0; index < 55; index++)
      fixture.db.put('job', taskIds[index], {
        projectId: fixture.project.id,
        status: index === 0 ? 'succeeded' : 'running',
        snapshot: { description: `取消测试 ${index}` },
        resultIds: [],
      });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '任务', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: '任务', exact: true });
      const card = drawer.getByRole('region', { name: '任务：取消测试 54', exact: true });
      await card.getByRole('button', { name: '取消任务', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await expect(card).toContainText('已取消');
      await drawer.getByRole('button', { name: '取消全部当前任务', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '确认', exact: true })
        .click();
      await expect
        .poll(
          () => fixture.db.list<Job>('job').filter((job) => job.status === 'interrupted').length,
        )
        .toBe(54);
      expect(fixture.db.require<Job>('job', taskIds[0]).status).toBe('succeeded');
    } finally {
      await app.close();
    }
  }));
