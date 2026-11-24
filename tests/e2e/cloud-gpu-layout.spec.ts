import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { cloudKey } from '../../src/features/cloud/types';

test('云实例随内容宽度排成三列、两列或一列，同排标题、信息和操作对齐', async () =>
  withContinuousFixture(async (fixture) => {
    const binding = {
      provider: 'xiangong' as const,
      accountId: 'test-account',
      instanceId: 'test-gpu',
      autoShutdown: true,
    };
    fixture.db.put('cloud_account', binding.accountId, { provider: 'xiangong', name: '演示账号' });
    fixture.db.put('comfy_service', 'test-service', {
      name: 'RTX 4090',
      baseUrl: 'http://127.0.0.1:1',
      enabled: false,
      headers: [],
      cloud: binding,
    });
    fixture.db.put('comfy_service', 'rh-fixture', {
      name: 'RunningHub',
      baseUrl: 'http://127.0.0.1:1',
      enabled: true,
      headers: [],
      runningHub: true,
    });
    fixture.db.put('runninghub_settings', 'runninghub', {
      hasKey: true,
      instanceType: 'default',
      serviceId: 'rh-fixture',
    });
    fixture.db.put('cloud_runtime', cloudKey(binding), {
      instance: {
        id: binding.instanceId,
        status: 'shutdown',
        gpuModel: 'RTX 4090',
        pricePerHour: 1.89,
      },
      events: [],
    });
    const app = await launchDesktop(fixture.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', (event, method, input) => {
          if (method === 'cloud.runningHubStatus')
            return {
              ok: true,
              value: {
                configured: true,
                account: { remainCoins: '253' },
                queue: {
                  apiKeyType: 'NORMAL',
                  concurrentLimit: 1,
                  runningCount: 0,
                  queuedCount: 0,
                },
              },
            };
          if (method === 'cloud.colabState')
            return {
              ok: true,
              value: {
                email: 'video-team@example.org',
                phase: 'off',
                spec: { variant: 'VARIANT_GPU', accelerator: 'G4', shape: 'SHAPE_STANDARD' },
                workspace: {
                  id: 'studio',
                  name: 'MVS-ComfyUI-Autumn-Collection-Episode-08-Production',
                },
              },
            };
          if (method === 'cloud.colabSpecs') return { ok: true, value: [] };
          return original(event, method, input);
        });
      });
      const page = await app.firstWindow();
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const grid = page.getByRole('region', { name: '已配置的云实例' });
      const cards = grid.getByRole('region');
      await expect(cards).toHaveCount(3);
      const runningHub = grid.getByRole('region', { name: 'RunningHub 平台' });
      const queue = runningHub.getByText('运行 0 / 排队 0');
      const removeConnection = runningHub.getByRole('button', { name: '移除 ComfyUI 连接' });
      await expect(queue).toBeVisible();
      await expect(removeConnection).toBeVisible();
      for (const [width, columns] of [
        [1600, 3],
        [1180, 2],
        [1060, 2],
        [900, 1],
      ]) {
        await page.setViewportSize({ width, height: 900 });
        const queueBottom = await queue.evaluate((value) => value.getBoundingClientRect().bottom);
        const removeTop = await removeConnection.evaluate(
          (button) => button.getBoundingClientRect().top,
        );
        expect(removeTop).toBeGreaterThan(queueBottom);
        const metrics = await cards.evaluateAll((elements) =>
          elements.map((card) => {
            const bounds = card.getBoundingClientRect();
            const footer = card.querySelector('footer')!.getBoundingClientRect();
            return {
              top: bounds.top,
              bottom: bounds.bottom,
              left: bounds.left,
              width: bounds.width,
              heading: card.querySelector('h2')!.getBoundingClientRect().top,
              facts: card.querySelector('dl')!.getBoundingClientRect().top,
              footer: footer.top,
              fits: card.scrollWidth <= card.clientWidth && bounds.right <= window.innerWidth,
            };
          }),
        );
        expect(new Set(metrics.map((card) => card.left)).size).toBe(columns);
        expect(metrics.every((card) => card.fits)).toBe(true);
        for (const [index, card] of metrics.entries()) {
          const firstInRow = metrics[index - (index % columns)];
          expect(card.width).toBeCloseTo(metrics[0].width, 0);
          expect(card.top).toBe(firstInRow.top);
          expect(card.bottom).toBe(firstInRow.bottom);
          expect(card.heading).toBe(firstInRow.heading);
          expect(card.facts).toBe(firstInRow.facts);
          expect(card.footer).toBe(firstInRow.footer);
        }
        if (columns === 3) await grid.screenshot({ path: resolve('.cache/cloud-gpu-aligned.png') });
      }
      await removeConnection.click();
      const dialog = page.getByRole('dialog', { name: '删除 ComfyUI 连接' });
      await expect(dialog).toContainText('删除“RunningHub”？');
      await dialog.getByRole('button', { name: '取消' }).click();
      await expect(dialog).toBeHidden();
    } finally {
      await app.close();
    }
  }));
