import { openWorkflowSection } from './helpers/workflow-editor';
import { expect, test } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkflowService } from '../../src/features/workflows/service';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';

test('resolution maps remain editable and trial parameters include the project tier', async () =>
  withContinuousFixture(async (fixture) => {
    fixture.projects.save({
      ...fixture.project,
      defaultSpec: { ...fixture.project.defaultSpec, resolution: '480p' },
    });
    const workflows = new WorkflowService(fixture.db);
    const workflow = workflows.save({
      name: '分辨率验证',
      outputType: 'video',
      modes: ['T2VA'],
      template: {
        '9': { class_type: 'ResolutionSelector', inputs: { megapixels: 0.4 } },
        '10': { class_type: 'SaveVideo', inputs: {} },
      },
      mappings: [],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 900 });
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await expect(page).toHaveTitle('MK Video Studio');
      await expect(page.locator('.application')).toBeVisible();
      await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
      await page.getByRole('tab', { name: '工作流', exact: true }).click();
      const card = page.getByRole('region', { name: '工作流：分辨率验证', exact: true });
      // 试运行必须明确显示可修改的档位，不能让用户猜 JSON 字段名。
      await card.getByRole('button', { name: '试运行', exact: true }).click();
      const trial = page.getByRole('dialog', { name: '工作流试运行', exact: true });
      const parameters = JSON.parse(await trial.getByLabel('统一参数（JSON）').inputValue());
      expect(parameters.resolution).toBe('480p');
      await trial.getByRole('button', { name: '关闭工作流试运行', exact: true }).click();
      await card.getByRole('button', { name: '编辑', exact: true }).click();
      await openWorkflowSection(page, '参数设置');
      const resolution = page.getByLabel('参数：分辨率档位', { exact: true });
      const resolutionDialog = page.getByRole('dialog', {
        name: '分辨率档位绑定设置',
        exact: true,
      });
      await resolution.getByRole('button', { name: '设置分辨率档位绑定', exact: true }).click();
      await resolutionDialog.getByRole('button', { name: '添加目标', exact: true }).click();
      await selectOption(page.getByLabel('分辨率档位 目标 1 节点', { exact: true }), '9');
      await selectOption(
        page.getByLabel('分辨率档位 目标 1 转换', { exact: true }),
        'resolutionMap',
      );
      for (const tier of ['480p', '720p', '1080p', '2K', '4K']) {
        const input = page.getByLabel(`分辨率档位 目标 1 ${tier} 工作流值`);
        await expect(input).toHaveValue('');
        await expect(input).not.toHaveAttribute('placeholder', /\S/);
      }
      await page.getByLabel('分辨率档位 目标 1 480p 工作流值').fill('0.4');
      await page.getByLabel('分辨率档位 目标 1 720p 工作流值').fill('1');
      await resolutionDialog.getByRole('button', { name: '完成', exact: true }).click();
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(fixture.db.require<typeof workflow>('workflow', workflow.id).mappings).toEqual([
        expect.objectContaining({
          source: 'resolution',
          nodeId: '9',
          input: 'megapixels',
          transform: 'resolutionMap',
          resolutionValues: [
            { resolution: '480p', value: 0.4 },
            { resolution: '720p', value: 1 },
          ],
        }),
      ]);
      await card.getByRole('button', { name: '编辑', exact: true }).click();
      await openWorkflowSection(page, '参数设置');
      await expect(page.getByLabel('分辨率档位 目标 1 720p 工作流值')).toHaveCount(0);
      await resolution.getByRole('button', { name: '设置分辨率档位绑定', exact: true }).click();
      await expect(page.getByLabel('分辨率档位 目标 1 720p 工作流值')).toHaveValue('1');
      await expect(page.getByLabel('分辨率档位 目标 1 4K 工作流值')).toHaveValue('');
      await page.getByLabel('分辨率档位 目标 1 480p 工作流值').scrollIntoViewIfNeeded();
      await expect(page.locator('vite-error-overlay')).toHaveCount(0);
      await page.screenshot({ path: join(tmpdir(), 'mk-video-resolution-mapping.png') });
      expect(pageErrors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
