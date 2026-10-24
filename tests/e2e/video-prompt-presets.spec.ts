import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDesktop } from './helpers/desktop';
test('video template dialog saves only to that video and save-as is reusable', async () => {
  test.setTimeout(60000);
  const root = mkdtempSync(join(tmpdir(), 'mk-e2e-presets-'));
  let app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.evaluate(async () => {
      const api = window.studio,
        ok = (r: any) => {
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        },
        p = ok(await api.projects.create({ name: '模板测试' }));
      ok(await api.videos.create({ projectId: p.id, title: 'A', productionMode: 'continuous' }));
      ok(await api.videos.create({ projectId: p.id, title: 'B', productionMode: 'continuous' }));
    });
    await page.reload();
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '编辑创意展开模板', exact: true }).click();
    await expect(page.getByText('仅对当前视频有效', { exact: true })).toBeVisible();
    await page.getByLabel('系统提示词模板', { exact: true }).fill('当前视频的创意规则');
    await page.getByRole('button', { name: '保存到当前视频', exact: true }).click();
    const configs = await page.evaluate(async () => {
      const ok = (r: any) => r.value,
        projects = ok(await window.studio.projects.list()),
        videos = ok(await window.studio.videos.list({ projectId: projects[0].id }));
      return Promise.all(
        videos.map(async (v: any) => ({
          title: v.title,
          config: ok(await window.studio.videoPrompts.get({ videoId: v.id })),
        })),
      );
    });
    expect(configs[0].config.bundle.operations['continuous:idea'].systemPrompt).toBe(
      '当前视频的创意规则',
    );
    expect(configs[1].config.bundle.operations['continuous:idea'].systemPrompt).not.toBe(
      '当前视频的创意规则',
    );
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '另存为提示词模板', exact: true }).click();
    await page.getByLabel('模板名称', { exact: true }).fill('我的持续镜头规则');
    await page.getByRole('button', { name: '保存新模板', exact: true }).click();
    const saved = await page.evaluate(async () => {
      const r = await window.studio.promptPresets.list({ productionMode: 'continuous' });
      return r.ok ? r.value.find((p) => p.name === '我的持续镜头规则') : undefined;
    });
    expect(saved).toBeTruthy();
    await page.getByRole('button', { name: '新建视频', exact: true }).click();
    await page.getByLabel('视频名称', { exact: true }).fill('C');
    await expect(page.getByLabel('提示词模板套装').locator('option')).toContainText([
      '持续镜头 · 默认',
      '我的持续镜头规则',
    ]);
    await page.getByLabel('提示词模板套装').selectOption(saved!.versions.at(-1)!.id);
    await page.getByRole('button', { name: '创建并打开', exact: true }).click();
    await expect(page.locator('.breadcrumb strong')).toHaveText('C');
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
    await page.getByRole('button', { name: '编辑创意展开模板', exact: true }).click();
    await expect(page.getByLabel('系统提示词模板')).toHaveValue('当前视频的创意规则');
    await page.getByLabel('系统提示词模板').fill('尚未保存的当前视频编辑');
    await expect(page.getByText('有未保存修改', { exact: true }).first()).toBeVisible();
    await app.evaluate(({ dialog, BrowserWindow }) => {
      dialog.showMessageBoxSync = () => 0;
      BrowserWindow.getAllWindows()[0].close();
    });
    await expect(page.getByLabel('系统提示词模板')).toHaveValue('尚未保存的当前视频编辑');
    expect(await page.evaluate(() => window.studio.system.health())).toMatchObject({ ok: true });
    await page.getByLabel('系统提示词模板').fill('当前视频的创意规则');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1;
    });
    await app.close();
    app = await launchDesktop(root);
    const reopened = await app.firstWindow();
    await reopened.waitForLoadState('load');
    await expect(reopened.locator('.brand')).toBeVisible();
    const persisted = await reopened.evaluate(async () => {
      const ok = (r: any) => r.value,
        ps = ok(await window.studio.projects.list()),
        vs = ok(await window.studio.videos.list({ projectId: ps[0].id })),
        c = vs.find((v: any) => v.title === 'C');
      return ok(await window.studio.videoPrompts.get({ videoId: c.id }));
    });
    expect(persisted.bundle.operations['continuous:idea'].systemPrompt).toBe('当前视频的创意规则');
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
