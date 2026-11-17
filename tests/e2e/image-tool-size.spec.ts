import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import type { Job } from '../../src/shared/domain';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('图片工具提示实际 API 尺寸，16:9 和 1K 可正常创建任务', async () =>
  withContinuousFixture(async (fixture) => {
    const settings = new SettingsService(fixture.db, fixture.root, {
      get: () => '',
      set: () => {},
    });
    const provider = settings.saveProvider({
      name: '尺寸测试',
      baseUrl: 'http://127.0.0.1:1',
      enabled: true,
      headers: [],
      models: [
        {
          id: 'image',
          name: '固定尺寸模型',
          model: 'test-image',
          kind: 'image',
          timeoutMs: 1000,
          imageOptions: { sizes: ['1024x1024', '1536x864', '2048x1152'] },
        },
      ],
    });
    settings.setImageGenerationDefaults({
      source: 'openai',
      modelRef: { providerId: provider.id, modelId: 'image' },
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('tab', { name: '工具箱', exact: true }).click();
      await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
      await selectOption(page.getByRole('combobox', { name: '图片比例', exact: true }), '16:9');
      const actualSize = page.getByRole('img', { name: /^实际提交尺寸：/ });
      await expect(actualSize).toHaveAttribute('title', /1536 × 864/);
      await selectOption(page.getByRole('combobox', { name: '图片分辨率', exact: true }), '2K');
      await expect(actualSize).toHaveAttribute('title', /2048 × 1152/);
      await selectOption(page.getByRole('combobox', { name: '图片分辨率', exact: true }), '1K');
      await page.getByRole('textbox', { name: '图片提示词', exact: true }).fill('横幅尺寸回归测试');
      await page.getByRole('button', { name: '生成图片', exact: true }).click();
      await expect
        .poll(
          () =>
            fixture.db.list<Job>('job').filter((job) => job.snapshot.tool?.kind === 'h3-image')
              .length,
        )
        .toBe(1);
      const job = fixture.db
        .list<Job>('job')
        .find((item) => item.snapshot.tool?.kind === 'h3-image')!;
      expect(job.snapshot.imageApi?.size).toBe('1536x864');
      await expect(
        page.getByText('图片模型不支持所选尺寸，请在生图设置中重新选择。', { exact: true }),
      ).toHaveCount(0);
      const historyCard = page.getByRole('button', { name: `查看图片任务 ${job.id}`, exact: true });
      await expect(historyCard).toBeVisible();
      // 离线 API 的提交结果可能是“待核实”，先等请求结束，再模拟明确的远端失败。
      await expect
        .poll(() => ['unknown', 'failed'].includes(fixture.db.require<Job>('job', job.id).status))
        .toBe(true);
      const rejected = fixture.db.require<Job>('job', job.id);
      fixture.db.put(
        'job',
        job.id,
        { ...rejected, status: 'failed', error: '测试服务拒绝生成' },
        rejected.revision,
      );
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('studio:event', { type: 'job.updated' });
      });
      await expect(historyCard).toContainText('失败');
      // 失败任务仍可追踪，离开页面再返回也不能被“仅成功”筛选隐藏。
      await page.reload();
      await page.getByRole('tab', { name: '工具箱', exact: true }).click();
      await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
      await expect(historyCard).toContainText('失败');
      const preview = page.locator('.h3-preview-panel');
      await expect(preview.getByRole('status')).toHaveText('失败');
      await preview.getByText('查看任务详情', { exact: true }).click();
      await expect(preview.locator('details')).toHaveAttribute('open', '');

      // 在隔离数据库推进任务阶段，通过真实桌面事件验证即时刷新，不调用远端生图。
      for (const [status, label, progress] of [
        ['queued', '排队中', undefined],
        ['running', '生成中 · 42%', 42],
        ['downloading', '下载结果', undefined],
      ] as const) {
        const current = fixture.db.require<Job>('job', job.id);
        fixture.db.put(
          'job',
          job.id,
          { ...current, status, progress, error: undefined },
          current.revision,
        );
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].webContents.send('studio:event', {
            type: 'job.updated',
          });
        });
        await expect(preview.getByRole('status')).toHaveText(label);
        await expect(historyCard).toContainText(label);
      }
      const image = await fixture.assets.media.importFile(
        resolve('tests/fixtures/visuals/forest.png'),
      );
      const resultId = randomUUID();
      fixture.db.put(
        'result',
        resultId,
        { jobId: job.id, projectId: job.projectId, fileId: image.id },
        0,
        job.id,
      );
      const completed = fixture.db.require<Job>('job', job.id);
      fixture.db.put(
        'job',
        job.id,
        { ...completed, status: 'succeeded', resultIds: [resultId] },
        completed.revision,
      );
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send('studio:event', { type: 'job.updated' });
      });
      await expect(preview.getByRole('img', { name: '生成图片预览', exact: true })).toBeVisible();
      await expect(
        historyCard.getByRole('img', { name: '历史生成图片', exact: true }),
      ).toBeVisible();
    } finally {
      await app.close();
    }
  }));
