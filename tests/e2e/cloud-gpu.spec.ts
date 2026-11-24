import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { chooseCloudProvider } from './helpers/cloud';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { resolve } from 'node:path';
import { cloudKey } from '../../src/features/cloud/types';
import type { RunningHubSettings } from '../../src/features/cloud/runninghub-service';

test('添加菜单显示三个平台，保存和再次编辑 RunningHub 都只保留一张卡片', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        let settings: RunningHubSettings | null = null;
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', (event, method, input) => {
          if (method === 'cloud.runningHubSettings') return { ok: true, value: settings };
          if (method === 'cloud.saveRunningHub') {
            settings = {
              id: 'runninghub',
              serviceId: 'rh-fixture',
              hasKey: true,
              revision: (settings?.revision ?? 0) + 1,
              instanceType: input.instanceType,
              createdAt: '',
              updatedAt: '',
            };
            return { ok: true, value: settings };
          }
          if (method === 'cloud.runningHubStatus') return { ok: true, value: { configured: true } };
          if (method === 'cloud.colabState')
            return { ok: true, value: { email: 'fixture@example.org', phase: 'off' } };
          if (method === 'cloud.colabSpecs') return { ok: true, value: [] };
          return original(event, method, input);
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const grid = page.getByRole('region', { name: '已配置的云实例' });
      await expect(grid.getByRole('region', { name: 'Google Colab 平台' })).toContainText('已关机');
      await expect(grid.getByRole('region')).toHaveCount(1);
      const add = page.getByRole('button', { name: '添加实例' });
      await add.click();
      await expect(page.getByRole('menuitem')).toHaveText(['仙宫云', 'Google Colab', 'RunningHub']);
      await page.keyboard.press('Escape');
      await chooseCloudProvider(page, 'RunningHub');
      const editor = page.getByRole('dialog', { name: 'RunningHub 设置' });
      await editor.getByLabel('API Key', { exact: true }).fill('fixture');
      await selectOption(editor.getByLabel('显存档位'), 'plus');
      await editor.getByRole('button', { name: '保存设置' }).click();
      const card = grid.getByRole('region', { name: 'RunningHub 平台' });
      await expect(card).toContainText('48G 显存');
      await chooseCloudProvider(page, 'RunningHub');
      await expect(editor.getByLabel('API Key', { exact: true })).toHaveValue('');
      await selectOption(editor.getByLabel('显存档位'), 'ultra');
      await editor.getByRole('button', { name: '保存设置' }).click();
      await page.getByRole('button', { name: '刷新', exact: true }).click();
      await expect(card).toContainText('84G 显存');
      await page.reload();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await expect(card).toContainText('84G 显存');
      await expect(grid.getByRole('region')).toHaveCount(2);
      await expect(page.getByRole('heading', { name: '暂无云实例' })).toHaveCount(0);
      await card.getByRole('button', { name: 'RunningHub 设置' }).click();
      await expect(editor).toBeVisible();
    } finally {
      await app.close();
    }
  }));

test('cloud account UI saves credentials and workflow inspection only warns beside an enabled submit action', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    let submissions = 0;
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system_stats') return void res.end(JSON.stringify({ system: {} }));
      if (req.url === '/object_info')
        return void res.end(
          JSON.stringify({
            SaveVideo: { input: { required: { ckpt_name: [['available.safetensors']] } } },
          }),
        );
      if (req.url === '/prompt') {
        submissions++;
        req.resume();
        return void res.end(JSON.stringify({ prompt_id: 'e2e-remote' }));
      }
      if (req.url === '/queue')
        return void res.end(
          JSON.stringify({ queue_running: [[1, 'e2e-remote']], queue_pending: [] }),
        );
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      service = settings.saveComfyService({
        name: '测试 ComfyUI',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
        headers: [],
        enabled: true,
      });
    new WorkflowService(f.db).save({
      name: '节点与模型提示测试',
      serviceId: service.id,
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: { ckpt_name: 'missing.safetensors' } } },
      mappings: [],
      outputNodes: ['1'],
    });
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', (event, method, input) => {
          if (method === 'cloud.instances') return { ok: true, value: [] };
          if (method === 'cloud.lookupAccountName')
            return { ok: true, value: { name: '平台昵称' } };
          return original(event, method, input);
        });
      });
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await expect(page.getByRole('heading', { name: '云 GPU', exact: true })).toBeVisible();
      const grid = page.getByRole('region', { name: '已配置的云实例' });
      await expect(page.getByRole('heading', { name: '暂无云实例' })).toBeVisible();
      await expect(grid.getByRole('region')).toHaveCount(0);
      await chooseCloudProvider(page, 'RunningHub');
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await chooseCloudProvider(page, '仙宫云');
      await page.getByLabel('账号名称').fill('我的云账号');
      await page.getByLabel('访问令牌', { exact: true }).fill('e2e-secret-not-a-real-token');
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '连接已有仙宫云实例' });
      await expect(picker.getByText('我的云账号')).toBeVisible();
      await page.getByRole('button', { name: '仙宫云设置', exact: true }).click();
      await expect(page.getByLabel('访问令牌', { exact: true })).toHaveValue('');
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await picker.getByRole('button', { name: '取消', exact: true }).click();
      await expect(grid.getByRole('region')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: '暂无云实例' })).toBeVisible();
      await page.screenshot({ path: resolve('.cache/cloud-gpu-empty.png') });
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      await page.getByRole('button', { name: '检查节点与模型', exact: true }).click();
      await page.getByText('1 项检查提示 · 查看详情', { exact: false }).click();
      await expect(
        page.getByText('节点 #1 ckpt_name：未找到模型 missing.safetensors', { exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: '试运行', exact: true }).click();
      await expect(page.getByRole('button', { name: '确认并试运行', exact: true })).toBeEnabled();
      await page.getByRole('button', { name: '查看工作流环境警示' }).click();
      await expect(page.getByRole('dialog', { name: '工作流环境警示' })).toBeVisible();
      await page.getByRole('button', { name: '关闭工作流环境警示' }).click();
      await page.getByRole('button', { name: '确认并试运行', exact: true }).click();
      await expect.poll(() => submissions).toBe(1);
      await page.screenshot({ path: resolve('.cache/workflow-inspection-warning.png') });
      await page.getByRole('button', { name: '关闭工作流试运行' }).click();
      await page.reload();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      await expect(page.getByText('1 项检查提示 · 查看详情', { exact: false })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }));

test('cloud instance card exposes power controls, execution selection and workflow settings without dependency checks', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    // No token is stored: refresh fails locally before any external request can be made.
    const a = f.db.put('cloud_account', 'fixture-account', {
        provider: 'xiangong',
        name: '演示账号',
        hasToken: false,
      }).data,
      settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'fixture-instance',
        autoShutdown: false,
      },
      s = settings.saveComfyService({
        name: '视频生成 GPU',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
        cloud: binding,
      });
    f.db.put('cloud_runtime', cloudKey(binding), {
      accountId: a.id,
      instanceId: binding.instanceId,
      instance: {
        id: binding.instanceId,
        name: 'GPU',
        status: 'shutdown',
        gpuModel: 'NVIDIA RTX 4090',
        pricePerHour: 2,
      },
      checkedAt: new Date().toISOString(),
      events: [],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const card = page.getByRole('region', { name: '云实例：视频生成 GPU' });
      await expect(
        page.getByRole('region', { name: '已配置的云实例' }).getByRole('region'),
      ).toHaveCount(1);
      await expect(page.getByRole('heading', { name: '暂无云实例' })).toHaveCount(0);
      await expect(card.getByText('NVIDIA RTX 4090')).toBeVisible();
      await expect(card.getByRole('button', { name: '开机', exact: true })).toBeEnabled();
      await expect(page.getByRole('button', { name: '检查节点与模型' })).toHaveCount(0);
      await expect(card.getByText(/最近读取/)).toHaveCount(0);
      await card.getByRole('button', { name: '更多实例操作' }).click();
      await page.getByRole('menuitemcheckbox', { name: '默认执行位置' }).click();
      await expect(card.getByText('默认执行', { exact: true })).toBeVisible();
      await card.getByRole('button', { name: '更多实例操作' }).click();
      await page.getByRole('menuitemcheckbox', { name: '本次完成后关机' }).click();
      await expect(card.getByText('本次完成后关机', { exact: true })).toBeVisible();
      await card.getByRole('button', { name: '更多实例操作' }).click();
      await page.getByRole('menuitemcheckbox', { name: '本次完成后关机' }).click();
      await expect(card.getByText('本次完成后关机', { exact: true })).toHaveCount(0);
      await page.screenshot({ path: resolve('.cache/cloud-gpu-resource.png') });
      await card.getByRole('button', { name: '更多实例操作' }).click();
      await page.getByRole('menuitem', { name: '工作流设置', exact: true }).click();
      await expect(page.getByRole('tab', { name: '工作流', exact: true })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      expect(await page.evaluate(() => window.studio.settings.list())).toMatchObject({
        ok: true,
        value: { activeComfyServiceId: s.id },
      });
    } finally {
      await app.close();
    }
  }));

test('account nickname is fetched before saving and stale replies never overwrite a newer token or custom name', async () =>
  withContinuousFixture(async (f) => {
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (method !== 'cloud.lookupAccountName') return original(event, method, input);
          if (input.token === 'old') await new Promise((r) => setTimeout(r, 1400));
          return { ok: true, value: { name: input.token === 'new' ? '新账号' : '旧账号' } };
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, '仙宫云');
      const token = page.getByLabel('访问令牌', { exact: true }),
        name = page.getByLabel('账号名称（可选）', { exact: true });
      await token.fill('old');
      await page.waitForTimeout(750);
      await token.fill('new');
      await expect(name).toHaveValue('新账号');
      await page.waitForTimeout(900);
      await expect(name).toHaveValue('新账号');
      await name.fill('自定义名称');
      await token.fill('third');
      await expect(page.getByRole('status')).toContainText('已获取平台昵称');
      await expect(name).toHaveValue('自定义名称');
      const result = await page.evaluate(() => window.studio.cloud.list());
      expect(result.ok && result.value.accounts).toEqual([]);
      await page.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await app.close();
    }
  }));

test('selecting an instance fills GPU model and web URL and clears fields when absent', async () =>
  withContinuousFixture(async (f) => {
    f.db.put('cloud_account', 'mapping-account', {
      provider: 'xiangong',
      name: 'Mapping account',
      hasToken: false,
    });
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', (event, method, input) =>
          method === 'cloud.instances'
            ? {
                ok: true,
                value: [
                  {
                    id: 'one',
                    name: 'Instance one',
                    status: 'running',
                    gpuModel: 'RTX 4090',
                    webUrl: 'https://one.example.test/comfy',
                  },
                  {
                    id: 'two',
                    name: 'Instance two',
                    status: 'shutdown',
                    gpuModel: 'RTX 5090',
                    webUrl: 'https://two.example.test',
                  },
                  { id: 'empty', name: 'No metadata', status: 'shutdown' },
                ],
              }
            : original(event, method, input),
        );
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await chooseCloudProvider(page, '仙宫云');
      await expect(page.getByLabel('仙宫云账号', { exact: true })).toHaveCount(0);
      const name = page.getByLabel('连接名称', { exact: true }),
        url = page.getByLabel('ComfyUI 访问地址', { exact: true });
      await expect(name).toHaveValue('RTX 4090');
      await expect(url).toHaveValue('https://one.example.test/comfy');
      await selectOption(page.getByLabel('已有实例', { exact: true }), 'two');
      await expect(name).toHaveValue('RTX 5090');
      await expect(url).toHaveValue('https://two.example.test');
      await name.fill('Custom name');
      await expect(name).toHaveValue('Custom name');
      await selectOption(page.getByLabel('已有实例', { exact: true }), 'empty');
      await expect(name).toHaveValue('');
      await expect(url).toHaveValue('');
      await expect(page.getByRole('button', { name: '保存连接', exact: true })).toBeDisabled();
      await page.getByRole('button', { name: '取消', exact: true }).click();
    } finally {
      await app.close();
    }
  }));

test('advanced boot displays retry status and can be cancelled from the instance card', async () =>
  withContinuousFixture(async (f) => {
    const a = f.db.put('cloud_account', 'retry-account', {
        provider: 'xiangong',
        name: 'Retry',
        hasToken: false,
      }).data,
      settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'retry-instance',
        autoShutdown: false,
      },
      service = settings.saveComfyService({
        name: 'Retry GPU',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
        cloud: binding,
      });
    f.db.put('cloud_runtime', cloudKey(binding), {
      accountId: a.id,
      instanceId: binding.instanceId,
      instance: { id: binding.instanceId, name: 'GPU', status: 'shutdown' },
      events: [],
    });
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        let retry: any, operation: any;
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (method === 'cloud.boot') {
            operation = { kind: 'boot', at: new Date().toISOString(), uncertain: false };
            return { ok: true, value: {} };
          }
          if (method === 'cloud.advancedBoot') {
            retry = { id: 'attempt', serviceId: input.serviceId, attempts: 2, status: 'waiting' };
            return { ok: true, value: {} };
          }
          if (method === 'cloud.cancelBoot') {
            retry = { ...retry, status: 'cancelled' };
            return { ok: true, value: {} };
          }
          const result = await original(event, method, input);
          if (method === 'cloud.list' && result.ok) {
            if (retry) result.value.runtimes[0].bootRetry = retry;
            if (operation) result.value.runtimes[0].operation = operation;
          }
          return result;
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      const card = page.getByRole('region', { name: '云实例：Retry GPU' });
      await expect(card.getByRole('button', { name: '高级开机', exact: true })).toHaveCount(0);
      await card.getByRole('button', { name: '开机选项', exact: true }).click();
      await page.getByRole('menuitem', { name: /高级开机/ }).click();
      await expect(
        card.getByRole('button', { name: '等待 GPU · 已试 2 次', exact: true }),
      ).toBeDisabled();
      await expect(card.locator('.cloud-boot-retry')).toHaveCount(0);
      await card.getByRole('button', { name: '开机选项', exact: true }).click();
      await expect(page.getByRole('menuitem', { name: /高级开机/ })).toBeDisabled();
      await page.getByRole('menuitem', { name: '取消开机', exact: true }).click();
      await expect(card.getByRole('button', { name: '开机', exact: true })).toBeEnabled();
      await page.screenshot({ path: resolve('.cache/cloud-power-split.png') });
      await card.getByRole('button', { name: '开机', exact: true }).click();
      await expect(card.getByRole('button', { name: '开机中…', exact: true })).toBeDisabled();
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await card
        .locator('.cloud-power')
        .screenshot({ path: resolve('.cache/cloud-power-starting.png') });
    } finally {
      await app.close();
    }
  }));

test('shutdown dialog explicitly opts into cancelling all instance tasks', async () =>
  withContinuousFixture(async (f) => {
    const a = f.db.put('cloud_account', 'cancel-fixture-account', {
        provider: 'xiangong',
        name: '演示账号',
        hasToken: false,
      }).data,
      settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'cancel-fixture',
        autoShutdown: false,
      },
      service = settings.saveComfyService({
        name: '取消任务测试 GPU',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
        cloud: binding,
      });
    const app = await launchDesktop(f.root);
    try {
      await app.evaluate(({ ipcMain }) => {
        const original = (ipcMain as any)._invokeHandlers.get('studio:request');
        (globalThis as any).shutdownCalls = [];
        ipcMain.removeHandler('studio:request');
        ipcMain.handle('studio:request', async (event, method, input) => {
          if (method === 'cloud.shutdown') {
            (globalThis as any).shutdownCalls.push(input);
            await new Promise((r) => setTimeout(r, 500));
            return { ok: true, value: {} };
          }
          return original(event, method, input);
        });
      });
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '云 GPU', exact: true }).click();
      await page.getByRole('button', { name: '关机并释放 GPU', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '关闭云实例' });
      await expect(dialog.getByLabel('取消此实例所有任务')).not.toBeChecked();
      await dialog.getByLabel('取消此实例所有任务').check();
      await dialog.getByRole('button', { name: '取消所有任务并关机', exact: true }).click();
      await expect(
        dialog.getByRole('button', { name: '正在取消任务并关机…', exact: true }),
      ).toBeDisabled();
      await expect(dialog).not.toBeVisible();
      expect(await app.evaluate(() => (globalThis as any).shutdownCalls)).toEqual([
        { serviceId: service.id, release: true, cancelTasks: true },
      ]);
    } finally {
      await app.close();
    }
  }));
