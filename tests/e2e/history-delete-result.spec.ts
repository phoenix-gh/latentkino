import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';

test('生成历史：已采用的版本不能删除，未采用的版本确认后彻底删除', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const segment = f.projects.workspace(f.video.id).segments[0];
    const clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
    const adopted = await seedResult(f, segment.id, clip);
    const old = await seedResult(f, segment.id, clip);
    // 测试辅助函数造的任务只有最少的快照，补上历史抽屉要显示的生成参数。
    for (const result of [adopted, old]) {
      const job = f.db.require<any>('job', result.jobId);
      f.db.put(
        'job',
        job.id,
        {
          ...job,
          resultIds: [result.id],
          snapshot: {
            ...job.snapshot,
            mode: 'T2VA',
            seed: 1,
            plannedSeconds: 1,
            prompts: { zh: '', en: 'test', submitLanguage: 'en', syncState: 'synced' },
          },
        },
        job.revision,
      );
    }
    const current = f.projects.workspace(f.video.id).segments[0];
    f.db.put('segment', current.id, { ...current, adoptedResultId: adopted.id }, current.revision);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      await page.getByRole('button', { name: '历史', exact: true }).click();
      const drawer = page.getByRole('dialog', { name: '生成历史' });
      const outputs = drawer.locator('.history-output');
      await expect(outputs).toHaveCount(2);

      // 历史按新到旧排列：第一个是未采用的旧版本，第二个是当前采用的版本，删除按钮禁用。
      const adoptedOutput = outputs.filter({ has: page.getByText('当前采用') });
      await expect(adoptedOutput.getByRole('button', { name: '删除' })).toBeDisabled();
      await expect(adoptedOutput.locator('.history-delete')).toHaveAttribute(
        'title',
        /已采用的版本不能删除/,
      );

      const oldOutput = outputs.filter({ has: page.getByText('采用此版本') });
      await oldOutput.getByRole('button', { name: '删除' }).click();
      const confirm = page.getByRole('alertdialog');
      await expect(confirm).toContainText('彻底删除这个版本');
      await confirm.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByText('已删除版本。')).toBeVisible();
      await expect(outputs).toHaveCount(1);
      await expect(drawer.getByText('当前采用')).toBeVisible();

      const remaining = await page.evaluate(async (videoId) => {
        const listed = await window.studio.history.list({ videoId, scope: 'video' });
        if (!listed.ok) throw Error(listed.error.message);
        return listed.value.items.flatMap((job) => job.results.map((result) => result.id));
      }, f.video.id);
      expect(remaining).toEqual([adopted.id]);
      expect(remaining).not.toContain(old.id);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
