import { openWorkflowSection } from './helpers/workflow-editor';
import { closeDesktop, launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { test, expect, _electron as electron, type Locator } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('parameter overview stays fixed around keyboard dialogs and remains readable in narrow windows', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-binding-layout-'));
  const app = await launchDesktop(data);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await page.getByRole('button', { name: '新增工作流', exact: true }).first().click();
    for (const mode of ['T2VA', 'I2VA', 'FL2VA', 'L2VA', 'Reference']) {
      await page.getByRole('checkbox', { name: mode, exact: true }).check();
    }
    await openWorkflowSection(page, '参数设置');
    const bindings = page.getByRole('region', { name: '参数绑定', exact: true });
    const promptSettings = bindings.getByRole('button', { name: '设置提示词绑定', exact: true });
    const promptDialog = page.getByRole('dialog', { name: '提示词绑定设置', exact: true });
    await expect(promptSettings).toHaveAccessibleDescription('未绑定 · 必需');
    await expect(promptSettings).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(promptSettings.locator('[data-slot="badge"]')).toHaveAttribute(
      'title',
      /T2VA.*Reference/,
    );
    // 两栏和单栏的临界宽度都检查真实几何位置，防止长状态遮住参数名或设置入口。
    for (const width of [960, 800]) {
      await page.setViewportSize({ width, height: 1000 });
      const panel = page.getByRole('tabpanel', { name: '参数设置', exact: true });
      const navigation = page.getByRole('tablist', { name: '工作流编辑分类' });
      const save = page.getByRole('button', { name: '保存工作流', exact: true });
      const panelBounds = (await panel.boundingBox())!;
      const navigationBounds = (await navigation.boundingBox())!;
      expect(navigationBounds.x + navigationBounds.width).toBeLessThanOrEqual(panelBounds.x + 1);
      const saveBounds = await save.boundingBox();
      expect(saveBounds!.y).toBeGreaterThanOrEqual(panelBounds.y + panelBounds.height);
      await panel.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      expect(await save.boundingBox()).toEqual(saveBounds);
      await promptSettings.scrollIntoViewIfNeeded();
      const headings = await bindings
        .locator('.binding-parameter-heading')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const heading = element.getBoundingClientRect();
            const name = element.querySelector('strong')!.getBoundingClientRect();
            const status = element.querySelector('[data-slot="badge"]')!.getBoundingClientRect();
            const action = element
              .querySelector('.binding-parameter-action')!
              .getBoundingClientRect();
            return {
              label: element.getAttribute('aria-label'),
              overflow: element.scrollWidth - element.clientWidth,
              nameInside: name.left >= heading.left && name.right <= heading.right,
              statusInside: status.left >= heading.left && status.right <= heading.right,
              actionInside: action.left >= heading.left && action.right <= heading.right,
              nameBeforeStatus: name.right <= status.left,
              statusBeforeAction: status.right <= action.left,
            };
          }),
        );
      expect(headings).toHaveLength(15);
      for (const heading of headings) {
        expect(heading.overflow, `${width}px ${heading.label}`).toBeLessThanOrEqual(1);
        expect(heading, `${width}px ${heading.label}`).toMatchObject({
          nameInside: true,
          statusInside: true,
          actionInside: true,
          nameBeforeStatus: true,
          statusBeforeAction: true,
        });
      }
      if (width === 960) {
        await page.screenshot({ path: join(tmpdir(), 'mk-workflow-binding-overview-960.png') });
      }
    }
    await promptSettings.scrollIntoViewIfNeeded();
    await promptSettings.focus();
    const beforeDialog = await readOverviewPosition(promptSettings);
    await page.keyboard.press('Enter');
    await expect(promptDialog).toBeVisible();
    await expect(
      promptDialog.getByRole('button', { name: '添加目标', exact: true }),
    ).toBeDisabled();
    await page.screenshot({ path: join(tmpdir(), 'mk-workflow-binding-dialog-800.png') });
    await page.keyboard.press('Escape');
    await expect(promptDialog).toHaveCount(0);
    await expect(
      page.getByRole('dialog', { name: '新增 ComfyUI 工作流', exact: true }),
    ).toBeVisible();
    await expect(promptSettings).toBeFocused();
    await expect.poll(() => readOverviewPosition(promptSettings)).toEqual(beforeDialog);
    // 空格也能进入设置；“完成”只关闭子弹窗，并将焦点和滚动位置交还原参数。
    await page.keyboard.press('Space');
    await expect(promptDialog).toBeVisible();
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    await expect(promptDialog).toHaveCount(0);
    await expect(promptSettings).toBeFocused();
    await expect.poll(() => readOverviewPosition(promptSettings)).toEqual(beforeDialog);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('parameter dialogs preserve the overview and draft until the workflow is saved or cancelled', async () => {
  // 包含子弹窗切换、保存后重新打开及取消草稿的完整流程，给后台窗口的动画留出时间。
  test.setTimeout(120000);
  const data = mkdtempSync(join(tmpdir(), 'mk-bindings-'));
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
    await expect(page.getByLabel('ComfyUI 服务', { exact: true })).toHaveAttribute(
      'data-value',
      '',
    );
    // 概览只显示参数和状态；导入前仍可查看说明，但不能添加目标。
    await openWorkflowSection(page, '参数设置');
    const bindings = page.getByRole('region', { name: '参数绑定', exact: true });
    const promptParameter = page.getByLabel('参数：提示词', { exact: true });
    const aspectParameter = page.getByLabel('参数：画面比例', { exact: true });
    const promptSettings = promptParameter.getByRole('button', {
      name: '设置提示词绑定',
      exact: true,
    });
    const aspectSettings = aspectParameter.getByRole('button', {
      name: '设置画面比例绑定',
      exact: true,
    });
    const promptDialog = page.getByRole('dialog', { name: '提示词绑定设置', exact: true });
    const aspectDialog = page.getByRole('dialog', { name: '画面比例绑定设置', exact: true });
    await expect(bindings.getByRole('button', { name: /^设置.+绑定$/ })).toHaveCount(15);
    await expect(page.getByRole('dialog', { name: /绑定设置$/ })).toHaveCount(0);
    await expect(bindings.getByRole('button', { name: '添加目标', exact: true })).toHaveCount(0);
    await expect(promptParameter.getByText('未绑定 · 必需', { exact: true })).toBeVisible();
    await expect(aspectParameter.getByText('未绑定', { exact: true })).toBeVisible();
    await promptSettings.click();
    await expect(promptDialog).toBeVisible();
    await expect(
      promptDialog.getByRole('button', { name: '添加目标', exact: true }),
    ).toBeDisabled();
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    await openWorkflowSection(page, '常规设置');
    await page.getByLabel('工作流名称', { exact: true }).fill('绑定验证');
    await openWorkflowSection(page, '工作流');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '1': { class_type: 'Text', inputs: { text: 'sample' } },
        '2': { class_type: 'Video', inputs: { aspect_ratio: '16:9', width: 1920, height: 1080 } },
        '3': { class_type: 'SaveVideo', inputs: { video: ['2', 0] } },
      }),
    );
    await openWorkflowSection(page, '参数设置');
    await promptSettings.scrollIntoViewIfNeeded();
    await promptSettings.focus();
    const beforeBinding = await readOverviewPosition(promptSettings);
    await promptSettings.click();
    await promptDialog.getByRole('button', { name: '添加目标', exact: true }).click();
    await expect(promptDialog.getByText('待完善 · 1 项', { exact: true })).toBeVisible();
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '1');
    await selectOption(page.getByLabel('提示词 目标 1 输入'), 'text');
    await expect(promptDialog.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    // 已有有效目标时新增空目标，也必须提示待完善，避免关闭后遗漏未完成配置。
    await promptDialog.getByRole('button', { name: '添加目标', exact: true }).click();
    await expect(promptDialog.getByText('待完善 · 1 项', { exact: true })).toBeVisible();
    await expect(promptDialog.getByText('已绑定 1 项', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '移除提示词 目标 2', exact: true }).click();
    await promptDialog.getByRole('button', { name: '完成', exact: true }).click();
    await expect(promptSettings).toBeFocused();
    await expect.poll(() => readOverviewPosition(promptSettings)).toEqual(beforeBinding);
    await aspectSettings.click();
    await expect(promptDialog).toHaveCount(0);
    await expect(page.getByLabel('提示词 目标 1 节点')).toHaveCount(0);
    await aspectDialog.getByRole('button', { name: '添加目标', exact: true }).click();
    await selectOption(page.getByLabel('画面比例 目标 1 节点'), '2');
    await selectOption(page.getByLabel('画面比例 目标 1 输入'), 'aspect_ratio');
    await page.keyboard.press('Escape');
    await expect(aspectDialog).toHaveCount(0);
    await expect(
      page.getByRole('dialog', { name: '新增 ComfyUI 工作流', exact: true }),
    ).toBeVisible();
    await promptSettings.click();
    await expect(page.getByLabel('提示词 目标 1 节点')).toHaveAttribute('data-value', '1');
    await expect(page.getByLabel('提示词 目标 1 输入')).toHaveAttribute('data-value', 'text');
    await promptDialog.getByRole('button', { name: '关闭提示词绑定设置', exact: true }).click();
    await expect(promptDialog).toHaveCount(0);
    await expect(promptParameter.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    await expect(aspectParameter.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    await openWorkflowSection(page, '工作流');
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
    await page
      .getByRole('region', { name: '工作流：绑定验证', exact: true })
      .getByRole('button', { name: '编辑', exact: true })
      .click();
    await openWorkflowSection(page, '参数设置');
    await expect(page.getByRole('dialog', { name: /绑定设置$/ })).toHaveCount(0);
    await expect(page.getByLabel('提示词 目标 1 节点')).toHaveCount(0);
    await expect(promptParameter.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    await expect(aspectParameter.getByText('已绑定 1 项', { exact: true })).toBeVisible();
    await aspectSettings.click();
    await expect(page.getByLabel('画面比例 目标 1 节点')).toHaveAttribute('data-value', '2');
    await expect(page.getByLabel('画面比例 目标 1 输入')).toHaveAttribute(
      'data-value',
      'aspect_ratio',
    );
    // 子弹窗完成仅保留到当前草稿；取消主编辑器后，重新打开应仍是已保存的输入。
    await selectOption(page.getByLabel('画面比例 目标 1 输入'), 'width');
    await aspectDialog.getByRole('button', { name: '完成', exact: true }).click();
    await page
      .getByRole('dialog', { name: '编辑工作流', exact: true })
      .getByRole('button', { name: '取消', exact: true })
      .click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page
      .getByRole('region', { name: '工作流：绑定验证', exact: true })
      .getByRole('button', { name: '编辑', exact: true })
      .click();
    await openWorkflowSection(page, '参数设置');
    await aspectSettings.click();
    await expect(page.getByLabel('画面比例 目标 1 输入')).toHaveAttribute(
      'data-value',
      'aspect_ratio',
    );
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
    await openWorkflowSection(page, '工作流');
    await page.getByLabel('工作流 API JSON').fill(
      JSON.stringify({
        '92': { class_type: 'SaveVideo', inputs: { video: ['136', 0] } },
        '136': {
          class_type: 'MiniMaxH3ReferenceToVideo',
          inputs: {
            prompt: ['138', 0],
            'ref_images.ref_image_0': ['137', 0],
            'ref_images.ref_image_1': ['139', 0],
            'ref_audios.ref_audio_0': ['140', 0],
          },
        },
        '137': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
        '138': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'old' } },
        '139': { class_type: 'LoadImage', inputs: { image: 'b.png' } },
        '140': { class_type: 'LoadAudio', inputs: { audio: 'a.wav' } },
      }),
    );
    await openWorkflowSection(page, '参数设置');
    const bindings = page.getByRole('region', { name: '参数绑定', exact: true });
    const imageSettings = bindings.getByRole('button', { name: '设置参考图绑定', exact: true });
    const referenceMaterials = bindings.getByLabel('参考素材', { exact: true });
    await expect(referenceMaterials.locator('.binding-parameter-heading')).toHaveCount(5);
    await expect(
      referenceMaterials.getByRole('button', { name: '设置首帧图片绑定', exact: true }),
    ).toBeVisible();
    await expect(
      referenceMaterials.getByRole('button', { name: '设置参考图绑定', exact: true }),
    ).toBeVisible();
    const audioSettings = bindings.getByRole('button', {
      name: '设置参考音频列表绑定',
      exact: true,
    });
    await expect(imageSettings).toHaveAccessibleDescription('已启用 1 项');
    await expect(audioSettings).toHaveAccessibleDescription('已识别，未启用');
    await expect(page.locator('.list-binding-details')).toHaveCount(0);
    await imageSettings.click();
    const imageDialog = page.getByRole('dialog', { name: '参考图绑定设置', exact: true });
    const list = imageDialog.getByLabel('参考图列表：136', { exact: true });
    await expect(list.getByText('已启用', { exact: true })).toBeVisible();
    await expect(list.getByText('ref_images.ref_image_{n}', { exact: true })).toBeVisible();
    await list.getByRole('checkbox').uncheck();
    await list.getByRole('button', { name: '停用', exact: true }).click();
    await expect(list.getByText('已识别，未启用', { exact: true })).toBeVisible();
    const fixedInputs = imageDialog.getByRole('region', { name: '固定序号输入', exact: true });
    await fixedInputs.getByRole('button', { name: '添加目标', exact: true }).click();
    await selectOption(imageDialog.getByLabel('参考图（按序号） 目标 1 节点'), '137');
    await expect(imageDialog.getByLabel('参考图（按序号） 目标 1 输入')).toHaveAttribute(
      'data-value',
      'image',
    );
    await list.getByRole('button', { name: '启用列表绑定', exact: true }).click();
    await expect(imageDialog.getByLabel('参考图（按序号） 目标 1 节点')).toHaveCount(0);
    await list.getByRole('checkbox').check();
    await imageDialog.getByRole('button', { name: '完成', exact: true }).click();
    await expect(imageSettings).toBeFocused();
    await audioSettings.click();
    const audioDialog = page.getByRole('dialog', { name: '参考音频列表绑定设置', exact: true });
    await expect(audioDialog.getByText('暂无素材来源', { exact: true })).toBeVisible();
    await audioDialog.getByRole('button', { name: '启用列表绑定', exact: true }).click();
    await audioDialog.getByRole('checkbox').check();
    await audioDialog.getByRole('checkbox').uncheck();
    await page.keyboard.press('Escape');
    await expect(audioDialog).toHaveCount(0);
    await expect(audioSettings).toBeFocused();
    await expect(audioSettings).toHaveAccessibleDescription('已启用 · 暂无来源');
    await expect(bindings.getByLabel('参数：参考图（按序号）', { exact: true })).toHaveCount(0);
    await expect(imageSettings).toHaveAccessibleDescription('已启用 1 项');
    await page.getByRole('button', { name: '设置提示词绑定', exact: true }).click();
    await page
      .getByRole('dialog', { name: '提示词绑定设置', exact: true })
      .getByRole('button', { name: '添加目标', exact: true })
      .click();
    await selectOption(page.getByLabel('提示词 目标 1 节点'), '138');
    await selectOption(page.getByLabel('提示词 目标 1 输入'), 'value');
    await page
      .getByRole('dialog', { name: '提示词绑定设置', exact: true })
      .getByRole('button', { name: '完成', exact: true })
      .click();
    await openWorkflowSection(page, '常规设置');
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
            listBindings: expect.arrayContaining([
              expect.objectContaining({
                source: 'referenceImages',
                nodeId: '136',
                inputPattern: 'ref_images.ref_image_{n}',
                loader: { nodeId: '137', input: 'image' },
              }),
              expect.objectContaining({
                source: 'referenceAudios',
                nodeId: '136',
                required: false,
              }),
            ]),
          }),
        ],
      },
    });
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

async function readOverviewPosition(settings: Locator) {
  return settings.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const scroller = element.closest('[role=tabpanel]')!;
    return {
      scrollTop: scroller.scrollTop,
      top: bounds.top,
      left: bounds.left,
      width: bounds.width,
      height: bounds.height,
    };
  });
}
