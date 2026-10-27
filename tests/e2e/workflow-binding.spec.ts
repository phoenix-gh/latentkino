import { closeDesktop } from './helpers/desktop';
import { readSelectOptions, selectOption } from './helpers/select';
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
    await expect(page.getByLabel('映射 1 统一参数')).toHaveAttribute('data-value', 'prompt');
    await expect(page.getByLabel('映射 2 统一参数')).toHaveAttribute('data-value', 'aspectRatio');
    const parameterOptions = await readSelectOptions(page.getByLabel('映射 1 统一参数'));
    expect(
      parameterOptions.filter((option) => option.label === '最终提示词（本次提交语言）'),
    ).toHaveLength(1);
    await page.getByLabel('工作流名称', { exact: true }).fill('绑定验证');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '1': { class_type: 'Text', inputs: { text: 'sample' } },
        '2': { class_type: 'Video', inputs: { aspect_ratio: '16:9', width: 1920, height: 1080 } },
        '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
      }),
    );
    await selectOption(page.getByLabel('映射 1 节点'), '1');
    await selectOption(page.getByLabel('映射 1 输入'), 'text');
    await selectOption(page.getByLabel('映射 2 节点'), '2');
    await selectOption(page.getByLabel('映射 2 输入'), 'aspect_ratio');
    await page.getByLabel('3 · SaveVideo', { exact: true }).check();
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
