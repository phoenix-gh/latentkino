import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Workflow } from '../../src/shared/domain';
import { compileWorkflow } from '../../src/features/workflows/compiler';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { resizeCanvas } from '../helpers/workflow-canvas';
import { launchDesktop } from './helpers/desktop';
import { openWorkflowSection } from './helpers/workflow-editor';
import { queueOpenDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';

async function createWorkflow(page: Page, name: string) {
  await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
  await page.getByRole('tab', { name: '工作流', exact: true }).click();
  await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
  await page.getByLabel('工作流名称').fill(name);
  await selectOption(page.getByLabel('输出类型'), 'image');
  await openWorkflowSection(page, '工作流');
}

test('从画布追踪节点，绑定宽度和修改固定高度，保存后按同一模板编译', async ({}, testInfo) =>
  withContinuousFixture(async (fixture) => {
    const canvas = resizeCanvas();
    const source = join(fixture.root, '尺寸.json');
    await writeFile(source, JSON.stringify(canvas));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await createWorkflow(page, '节点缩放工作流');
      await queueOpenDialog(app, { paths: [source] });
      await page.getByRole('button', { name: '选择 JSON 文件' }).click();
      const graph = page.getByRole('region', { name: '工作流节点图' });
      const details = graph.getByRole('complementary', { name: '节点详情' });
      await graph.getByRole('button', { name: '查看节点 #3 保存图片' }).click();
      await expect(graph.locator('.react-flow__edge.is-traced')).toHaveCount(2);
      await details.getByRole('button', { name: /images.*#2/ }).click();
      await expect(details.getByRole('heading', { name: '调整尺寸' })).toBeVisible();
      await selectOption(details.getByLabel('绑定 width'), 'width');
      await details.getByRole('button', { name: '编辑常量 height' }).click();
      const constant = page.getByRole('dialog', { name: '编辑常量' });
      await constant.getByRole('spinbutton').fill('896');
      await constant.getByRole('button', { name: '应用常量' }).click();
      await expect(details.getByRole('button', { name: '编辑常量 height' })).toHaveText('896');
      await details.getByRole('button', { name: '编辑常量 height' }).click();
      await constant.getByRole('spinbutton').fill('333');
      await constant.getByRole('button', { name: '取消' }).click();
      await expect(details.getByRole('button', { name: '编辑常量 height' })).toHaveText('896');
      await graph.getByRole('button', { name: '适应画布' }).click();
      await page
        .getByRole('dialog')
        .screenshot({ path: testInfo.outputPath('workflow-graph.png') });
      await page.getByRole('button', { name: '保存工作流' }).click();
      const card = page.getByRole('region', { name: '工作流：节点缩放工作流', exact: true });
      await card.getByRole('button', { name: '编辑', exact: true }).click();
      await openWorkflowSection(page, '工作流');
      await selectOption(graph.getByLabel('节点图布局'), 'api');
      await selectOption(graph.getByLabel('定位节点'), '2');
      await expect(details.getByLabel('绑定 width')).toHaveAttribute('data-value', 'width');
      await expect(details.getByRole('button', { name: '编辑常量 height' })).toHaveText('896');
      await details.getByRole('button', { name: '参数设置', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '宽度绑定设置' })).toBeVisible();
      const saved = fixture.db
        .list<Workflow>('workflow')
        .find((row) => row.name === '节点缩放工作流')!;
      expect(saved.sourceCanvas).toEqual(canvas);
      expect(compileWorkflow(saved, { width: 1280 })['2'].inputs).toMatchObject({
        width: 1280,
        height: 896,
        image: ['1', 0],
      });
    } finally {
      await app.close();
    }
  }));

test('特殊插件画布可预览，补充同一画布的 API 后才能编辑参数', async () =>
  withContinuousFixture(async (fixture) => {
    const source = join(fixture.root, '插件.json');
    const companion = join(fixture.root, '配套.json');
    const canvas = resizeCanvas();
    canvas.nodes[1].type = 'CustomResize';
    await writeFile(source, JSON.stringify(canvas));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await createWorkflow(page, '插件预览');
      await queueOpenDialog(app, { paths: [source] });
      await page.getByRole('button', { name: '选择 JSON 文件' }).click();
      await expect(page.getByText(/待转换 · 查看/)).toBeVisible();
      const graph = page.getByRole('region', { name: '工作流节点图' });
      await graph.getByRole('button', { name: '查看节点 #2 调整尺寸' }).click();
      await expect(graph.getByRole('heading', { name: '原始控件值' })).toBeVisible();
      await writeFile(companion, JSON.stringify({ '9': { class_type: 'Unknown', inputs: {} } }));
      await queueOpenDialog(app, { paths: [companion] });
      await page.getByRole('button', { name: '补充 API 文件' }).click();
      await expect(page.getByText(/请选择同一张画布的 API 导出文件/)).toBeVisible();
      await expect(graph.getByRole('heading', { name: '原始控件值' })).toBeVisible();
      await writeFile(
        companion,
        JSON.stringify({
          '1': { class_type: 'LoadImage', inputs: { image: 'source.png' } },
          '2': { class_type: 'CustomResize', inputs: { image: ['1', 0], width: 640 } },
          '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'out' } },
        }),
      );
      await queueOpenDialog(app, { paths: [companion] });
      await page.getByRole('button', { name: '补充 API 文件' }).click();
      await graph.getByRole('button', { name: '查看节点 #2 调整尺寸' }).click();
      await expect(graph.getByRole('button', { name: '编辑常量 width' })).toHaveText('640');
    } finally {
      await app.close();
    }
  }));
