import { closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('new workflow exposes prompt and aspect bindings before import and saves chosen node inputs', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-bindings-')),
    env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>;
  const executablePath = process.env.MK_STUDIO_TEST_EXE;
  const app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
    await expect(page.getByLabel('ComfyUI 服务', { exact: true })).toHaveAttribute(
      'data-value',
      '',
    );
    // 统一参数逐项列出；导入工作流前不能添加目标，缺少的必需绑定直接标在该项上。
    const promptParameter = page.getByLabel('参数：提示词', { exact: true });
    const aspectParameter = page.getByLabel('参数：画面比例', { exact: true });
    await expect(promptParameter.getByText('未绑定 · I2VA 需要', { exact: true })).toBeVisible();
    await expect(
      promptParameter.getByRole('button', { name: '添加目标', exact: true }),
    ).toBeDisabled();
    await page.getByLabel('工作流名称', { exact: true }).fill('绑定验证');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '1': { class_type: 'Text', inputs: { text: 'sample' } },
        '2': { class_type: 'Video', inputs: { aspect_ratio: '16:9', width: 1920, height: 1080 } },
        '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
      }),
    );
    await promptParameter.getByRole('button', { name: '添加目标', exact: true }).click();
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '1');
    await selectOption(page.getByLabel('提示词 目标 1 输入'), 'text');
    await expect(promptParameter.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    await aspectParameter.getByRole('button', { name: '添加目标', exact: true }).click();
    await selectOption(page.getByLabel('画面比例 目标 1 节点'), '2');
    await selectOption(page.getByLabel('画面比例 目标 1 输入'), 'aspect_ratio');
    // 导入时自动勾选保存类输出节点。
    await expect(page.getByLabel('3 · SaveVideo', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: '保存工作流', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const saved = await page.evaluate(() => window.studio.settings.list());
    expect(saved).toMatchObject({
      ok: true,
      value: {
        workflows: expect.arrayContaining([
          expect.objectContaining({
            mappings: expect.arrayContaining([
              expect.objectContaining({ source: 'prompt', nodeId: '1', input: 'text' }),
              expect.objectContaining({
                source: 'aspectRatio',
                nodeId: '2',
                input: 'aspect_ratio',
              }),
            ]),
          }),
        ]),
      },
    });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
test('dynamic reference inputs are recognised as an enabled list binding and saved', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-list-bindings-'));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const executablePath = process.env.MK_STUDIO_TEST_EXE;
  const app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
    await page.getByLabel('工作流名称', { exact: true }).fill('参考生视频');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '92': { class_type: 'SaveVideo', inputs: { video: ['136', 0] } },
        '136': {
          class_type: 'MiniMaxH3ReferenceToVideo',
          inputs: {
            prompt: ['138', 0],
            'ref_images.ref_image_0': ['137', 0],
            'ref_images.ref_image_1': ['139', 0],
          },
        },
        '137': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
        '138': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'old' } },
        '139': { class_type: 'LoadImage', inputs: { image: 'b.png' } },
      }),
    );
    const list = page.getByLabel('参考图列表：136', { exact: true });
    await expect(list.getByText('已启用', { exact: true })).toBeVisible();
    await expect(list.getByText('ref_images.ref_image_{n}', { exact: true })).toBeVisible();
    await expect(
      page
        .getByLabel('参数：参考图（按序号）', { exact: true })
        .getByText('由参考素材列表提供', { exact: true }),
    ).toBeVisible();
    await page
      .getByLabel('参数：提示词', { exact: true })
      .getByRole('button', { name: '添加目标', exact: true })
      .click();
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '138');
    await selectOption(page.getByLabel('提示词 目标 1 输入'), 'value');
    await page.getByLabel('Reference', { exact: true }).check();
    await page.getByRole('button', { name: '保存工作流', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const saved = await page.evaluate(() => window.studio.settings.list());
    expect(saved).toMatchObject({
      ok: true,
      value: {
        workflows: [
          expect.objectContaining({
            outputNodes: ['92'],
            listBindings: [
              expect.objectContaining({
                source: 'referenceImages',
                nodeId: '136',
                inputPattern: 'ref_images.ref_image_{n}',
                loader: { nodeId: '137', input: 'image' },
              }),
            ],
          }),
        ],
      },
    });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
