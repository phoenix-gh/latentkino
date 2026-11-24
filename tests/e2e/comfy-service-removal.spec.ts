import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { cloudKey } from '../../src/features/cloud/types';
test('cloud service cards show origin and no edit action, and local services can be removed', async () =>
  withContinuousFixture(async (f) => {
    const settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} }),
      local = settings.saveComfyService({
        name: 'Local',
        baseUrl: 'http://127.0.0.1:1',
        headers: [],
        enabled: true,
      }),
      a = f.db.put('cloud_account', 'a', { name: '云账号' }).data,
      binding = {
        provider: 'xiangong' as const,
        accountId: a.id,
        instanceId: 'instance-42',
        autoShutdown: false,
      };
    settings.saveComfyService({
      name: 'GPU connection',
      baseUrl: local.baseUrl,
      headers: [],
      enabled: true,
      cloud: binding,
    });
    f.db.put('cloud_runtime', cloudKey(binding), {
      instance: { gpuModel: 'RTX 4090', status: 'running' },
    });
    for (const type of ['runningHub', 'colab']) {
      f.db.put('comfy_service', type, {
        name: type,
        baseUrl: local.baseUrl,
        headers: [],
        enabled: true,
        [type]: type === 'colab' ? { accountId: 'fixture', workspaceId: 'fixture' } : true,
      });
    }
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      const cloud = page.getByRole('region', { name: 'ComfyUI 服务：GPU connection' }),
        card = page.getByRole('region', { name: 'ComfyUI 服务：Local', exact: true });
      await expect(cloud.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
      await expect(cloud.getByText('云 GPU · 仙宫云')).toBeVisible();
      await expect(cloud.getByText('实例：instance-42')).toBeVisible();
      await expect(cloud.getByText('GPU：RTX 4090')).toBeVisible();
      await expect(card.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
      await card.getByRole('button', { name: '删除', exact: true }).click();
      await page
        .getByRole('dialog', { name: '删除 ComfyUI 连接' })
        .getByRole('button', { name: '确认删除' })
        .click();
      await expect(card).toHaveCount(0);
      await page.reload();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      await expect(card).toHaveCount(0);
      await cloud.getByRole('button', { name: '管理云 GPU' }).click();
      await expect(page.getByRole('heading', { name: '云 GPU', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '连接设置', exact: true }).click();
      await page
        .getByLabel('ComfyUI 访问地址', { exact: true })
        .fill('https://updated.example.test');
      await page.getByRole('button', { name: '保存连接', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '云 GPU 连接设置' })).not.toBeVisible();
      await page.getByRole('button', { name: '连接设置', exact: true }).click();
      await expect(page.getByLabel('ComfyUI 访问地址', { exact: true })).toHaveValue(
        'https://updated.example.test',
      );
      await page.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      await expect(cloud.getByText('https://updated.example.test', { exact: true })).toBeVisible();
      for (const provider of ['colab', 'runningHub']) {
        const providerCard = page.getByRole('region', {
          name: 'ComfyUI 服务：' + provider,
          exact: true,
        });
        await providerCard.getByRole('button', { name: '删除', exact: true }).click();
        await page.getByRole('button', { name: '确认删除', exact: true }).click();
        await expect(providerCard).toHaveCount(0);
      }
      await cloud.getByRole('button', { name: '管理云 GPU' }).click();
      await page.getByRole('button', { name: '更多实例操作' }).click();
      await page.getByRole('menuitem', { name: '移除 ComfyUI 连接' }).click();
      await page.getByRole('button', { name: '确认删除', exact: true }).click();
      await expect(page.getByRole('region', { name: '云实例：GPU connection' })).toHaveCount(0);
      await page.reload();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      await expect(page.getByRole('heading', { name: '连接 ComfyUI' })).toBeVisible();
      await expect(cloud.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
