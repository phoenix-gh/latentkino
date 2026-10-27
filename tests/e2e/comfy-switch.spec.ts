import { selectOption } from './helpers/select';
import { test, expect } from '@playwright/test';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { resolve } from 'node:path';
test('switching ComfyUI sends new tasks to the selected server and persists the choice', async () =>
  withContinuousFixture(async (f) => {
    // 隔离窗口隐藏时，浮层稳定性检查需等待较慢的动画帧；此流程包含多次弹窗切换。
    test.setTimeout(90000);
    const clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      a = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      b = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      settings = new SettingsService(f.db, f.root, { get: () => '', set: () => {} });
    const first = settings.saveComfyService({
        name: '本机 A',
        baseUrl: a.url,
        headers: [],
        enabled: true,
      }),
      second = settings.saveComfyService({
        name: '远程 B',
        baseUrl: b.url,
        headers: [],
        enabled: true,
      });
    const workflow = new WorkflowService(f.db).save({
      name: '测试工作流',
      outputType: 'video',
      modes: ['T2VA'],
      template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '' } } },
      mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt', required: true }],
      outputNodes: ['1'],
      maxSeconds: 10,
      maxReferences: 0,
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      const firstCard = page.getByRole('region', { name: 'ComfyUI 服务：本机 A', exact: true }),
        secondCard = page.getByRole('region', { name: 'ComfyUI 服务：远程 B', exact: true });
      await expect(page.getByLabel('当前生成服务')).toHaveCount(0);
      await secondCard.getByRole('button', { name: '设为默认', exact: true }).click();
      await expect(secondCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const submit = () =>
        page.evaluate(
          async (input) => {
            const r = await window.studio.jobs.trial(input);
            if (!r.ok) throw Error(r.error.message);
            return r.value;
          },
          { projectId: f.project.id, workflowId: workflow.id, parameters: { prompt: 'forward' } },
        );
      const jobB = await submit();
      expect(jobB.snapshot.serviceId).toBe(second.id);
      await firstCard.getByRole('button', { name: '设为默认', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(secondCard.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
      await expect.poll(() => b.submissions.length).toBe(1);
      expect(a.submissions).toHaveLength(0);
      const jobA = await submit();
      expect(jobA.snapshot.serviceId).toBe(first.id);
      await expect.poll(() => a.submissions.length).toBe(1);
      await page.reload();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '服务连接', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '默认', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await firstCard.getByRole('button', { name: '默认', exact: true }).click();
      await expect(firstCard.getByRole('button', { name: '设为默认', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '默认', exact: true })).toHaveCount(0);
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      const workflowCard = page.getByRole('region', { name: '工作流：测试工作流', exact: true });
      await workflowCard.getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑工作流', exact: true });
      await expect(editor.getByLabel('ComfyUI 服务', { exact: true })).toHaveAttribute(
        'data-value',
        '',
      );
      await selectOption(editor.getByLabel('ComfyUI 服务', { exact: true }), second.id);
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(workflowCard).toContainText('指定服务：远程 B');
      const pinnedJob = await submit();
      expect(pinnedJob.snapshot.serviceId).toBe(second.id);
      await workflowCard.getByRole('button', { name: '试运行', exact: true }).click();
      const trialDialog = page.getByRole('dialog', { name: '工作流试运行', exact: true });
      await selectOption(trialDialog.getByLabel('本次执行位置', { exact: true }), first.id);
      await trialDialog.getByRole('button', { name: '确认并试运行', exact: true }).click();
      await expect.poll(() => a.submissions.length).toBe(2);
      const currentSettings = await page.evaluate(() => window.studio.settings.list());
      expect(currentSettings.ok && currentSettings.value.activeComfyServiceId).toBeUndefined();
      await trialDialog.getByRole('button', { name: '关闭工作流试运行', exact: true }).click();
      await workflowCard.getByRole('button', { name: '编辑', exact: true }).click();
      await selectOption(editor.getByLabel('ComfyUI 服务', { exact: true }), '');
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(workflowCard).toContainText('系统默认：尚未设置');
      const missingDefault = await page.evaluate(async (input) => window.studio.jobs.trial(input), {
        projectId: f.project.id,
        workflowId: workflow.id,
        parameters: { prompt: 'forward' },
      });
      expect(missingDefault.ok).toBe(false);
      if (!missingDefault.ok) expect(missingDefault.error.code).toBe('COMFY_SERVICE_REQUIRED');
      await page.screenshot({ path: 'docs/verification/screenshots/comfy-module.png' });
    } finally {
      await app.close();
      await a.close();
      await b.close();
    }
  }));
