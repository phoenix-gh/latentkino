import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

test('窄素材栏内图文工具按钮整项换行，文字完整可见', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      const toolbar = page.locator('.edit-graphic-library .edit-library-toolbar');
      const buttons = toolbar.getByRole('button');
      await expect(buttons).toHaveCount(4);
      for (const width of [1100, 1672]) {
        await page.setViewportSize({ width, height: 900 });
        const clippedLabels = await buttons.evaluateAll((elements) =>
          elements.flatMap((button) => {
            const label = Array.from(button.childNodes).find(
              (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
            );
            if (!label) throw new Error('图文操作缺少文字');
            const range = document.createRange();
            range.selectNodeContents(label);
            const lines = range.getClientRects();
            const text = range.getBoundingClientRect();
            const bounds = button.getBoundingClientRect();
            const toolbarBounds = button.parentElement!.getBoundingClientRect();
            const fits =
              lines.length === 1 &&
              text.top >= bounds.top &&
              text.bottom <= bounds.bottom &&
              text.left >= bounds.left &&
              text.right <= bounds.right &&
              bounds.right <= toolbarBounds.right + 1;
            return fits ? [] : [label.textContent];
          }),
        );
        expect(clippedLabels).toEqual([]);
      }
      await toolbar.getByRole('button', { name: '新建图文' }).click();
      await expect(page.getByRole('menuitem', { name: '新建文字卡' })).toBeVisible();
      await page.keyboard.press('Escape');
      await toolbar.getByRole('button', { name: '从项目共享导入' }).click();
      await expect(page.getByRole('dialog', { name: '从项目共享导入' })).toBeVisible();
    } finally {
      await app.close();
    }
  }));

async function adoptVideo(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const adopted = await seedResult(
    f,
    segment.id,
    await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
  );
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      title: '开场',
      adoptedResultId: adopted.id,
      adoptedSelection: { resultId: adopted.id, inUs: 0, outUs: 1000000 },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
}

test('图文素材：新建文字卡素材，双击放到播放头处，修改文字和位置，监视器实时叠加', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();

      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '新建文字卡', exact: true }).click();
      const assets = page.locator('.edit-graphic-asset');
      await expect(assets).toHaveCount(1);
      await expect(page.locator('.edit-property-track')).toHaveText('图文素材');
      // 素材的属性面板没有显示时间。
      await expect(page.getByLabel('图文开始时间（秒）')).toHaveCount(0);
      const firstLine = page.getByLabel('第 1 行文字');
      await firstLine.fill('Take only + quantity.');
      await firstLine.blur();
      await expect(assets.first()).toContainText('Take only + quantity.');

      await page.getByRole('button', { name: /^图文素材：文字卡/ }).dblclick();
      const blocks = page.locator('.edit-timeline-clip.graphic');
      await expect(blocks).toHaveCount(1);
      await expect(page.locator('.edit-property-track')).toHaveText('图文 1');
      const overlay = page.locator('.edit-monitor .edit-program-graphic');
      await expect(overlay.first()).toHaveText('Take only + quantity.');

      // 属性面板顶部的迷你画面兼位置选择器：点左上落点。
      const spots = page.getByRole('radiogroup', { name: '图文位置' });
      await expect(spots.getByRole('radio', { name: '放在右侧' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await spots.getByRole('radio', { name: '放在左上' }).click();
      await expect(spots.getByRole('radio', { name: '放在左上' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      // 迷你画面里也按新位置画出这张卡片。
      await expect(page.locator('.graphic-stage .edit-program-graphic')).toHaveCount(2);
      const box = await overlay.first().boundingBox();
      const stage = await page.locator('.edit-program-stage').boundingBox();
      expect(box!.x - stage!.x).toBeLessThan(stage!.width * 0.1);
      expect(box!.y - stage!.y).toBeLessThan(stage!.height * 0.15);

      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const saved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document;
      }, f.video.id);
      expect(saved.graphicLibrary).toHaveLength(1);
      expect(saved.graphics![0]).toMatchObject({ position: 'top-left', track: 1 });
      expect(saved.graphics![0].lines[0].widthEm).toBeGreaterThan(5);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));

test('图文：logo 放在图文 2 全程显示，文字卡在图文 1 中途叠加，两者同时出现', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const logo = join(f.root, 'logo.png');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00FF00:s=40x20',
      '-frames:v',
      '1',
      logo,
    ]);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await queueOpenDialog(app, { paths: [logo] });
      await page.getByRole('button', { name: '图片', exact: true }).click();
      await expect(page.getByRole('button', { name: '图文素材：图片 logo.png' })).toBeVisible();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '新建角标', exact: true }).click();

      await page.getByRole('button', { name: '添加轨道', exact: true }).click();
      await page.getByRole('menuitem', { name: '添加图文轨', exact: true }).click();
      await expect(page.locator('[data-graphic-track="2"]')).toHaveText('图文 2');

      // 图文 2 在上面一行：把 logo 拖进去；角标拖进图文 1。
      const graphicRows = page.locator('.timeline-editor-edit-row');
      const rowIndex = async (track: number) =>
        page
          .locator('.edit-track-labels > div')
          .evaluateAll(
            (labels, wanted) =>
              labels.findIndex((label) => label.getAttribute('data-graphic-track') === wanted) - 1,
            String(track),
          );
      await page
        .getByRole('button', { name: '图文素材：图片 logo.png' })
        .dragTo(graphicRows.nth(await rowIndex(2)), { targetPosition: { x: 40, y: 14 } });
      await page
        .getByRole('button', { name: /^图文素材：角标/ })
        .dragTo(graphicRows.nth(await rowIndex(1)), { targetPosition: { x: 40, y: 14 } });
      await expect(page.locator('.edit-timeline-clip.graphic')).toHaveCount(2);

      // 播放头在 0.6 秒：logo 和角标同时显示，logo 在右下、角标在左上。
      await page
        .locator('.timeline-editor-time-area-interact')
        .click({ position: { x: 60, y: 10 } });
      await expect(page.locator('.edit-monitor .edit-program-image')).toHaveCount(1);
      await expect(page.locator('.edit-monitor .edit-program-graphic.corner')).toHaveCount(1);
      const stage = (await page.locator('.edit-program-stage').boundingBox())!;
      const image = (await page.locator('.edit-monitor .edit-program-image').boundingBox())!;
      expect(image.x + image.width).toBeGreaterThan(stage.x + stage.width * 0.8);

      const saved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document;
      }, f.video.id);
      expect(saved.graphics).toBeUndefined();
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const after = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document;
      }, f.video.id);
      expect(after.graphicTrackCount).toBe(2);
      expect(after.graphics!.map((graphic) => [graphic.template, graphic.track])).toEqual(
        expect.arrayContaining([
          ['image', 2],
          ['corner', 1],
        ]),
      );

      // 同类轨道之间可以直接拖：角标从图文 1 拖到图文 2，拖动中高亮目标轨道。
      // 按住块的中部拖，避开播放头竖线。
      const corner = page.locator('.edit-timeline-clip.graphic', { hasText: '角标' });
      const cornerBox = (await corner.boundingBox())!;
      const upperRow = (await graphicRows.nth(await rowIndex(2)).boundingBox())!;
      await page.mouse.move(cornerBox.x + 160, cornerBox.y + cornerBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(cornerBox.x + 165, cornerBox.y + cornerBox.height / 2, { steps: 3 });
      await page.mouse.move(cornerBox.x + 165, upperRow.y + upperRow.height / 2, { steps: 8 });
      await expect(page.locator('.edit-track-drop-target')).toBeVisible();
      await page.mouse.up();
      await expect(page.locator('.edit-track-drop-target')).toHaveCount(0);
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const moved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document;
      }, f.video.id);
      expect(moved.graphics!.map((graphic) => [graphic.template, graphic.track])).toEqual(
        expect.arrayContaining([
          ['image', 2],
          ['corner', 2],
        ]),
      );
    } finally {
      await app.close();
    }
  }));

test('图文素材：从剧本提取，每个标记一个素材并带出处，拖到图文轨使用', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    f.db.put(
      'stage',
      randomUUID(),
      {
        videoId: f.video.id,
        stage: 'script',
        status: 'confirmed',
        dependencyIds: [],
        content: [
          '第 3 场　内景. 厨房 - 上午',
          'Max',
          "I didn't mean to!",
          "【图文：文字卡｜I didn't mean to｜Meaning: I did not do it on purpose】",
          '【图文：角标｜LATER IN THIS EPISODE...】',
        ].join('\n'),
      },
      0,
      f.video.id,
    );
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '从剧本提取', exact: true }).click();
      await expect(page.getByText('已从剧本提取 2 个图文素材')).toBeVisible();
      await expect(page.getByRole('tab', { name: '图文 2' })).toBeVisible();
      const card = page.getByRole('button', { name: /^图文素材：文字卡/ });
      await expect(card).toContainText("第 3 场 · I didn't mean to!");
      // 提取不会放到时间轴上。
      await expect(page.locator('.edit-timeline-clip.graphic')).toHaveCount(0);

      await card.dragTo(page.locator('.timeline-editor-edit-row').nth(1), {
        targetPosition: { x: 40, y: 14 },
      });
      await expect(page.locator('.edit-timeline-clip.graphic')).toHaveCount(1);
      await expect(page.getByLabel('第 2 行出现时刻（秒）')).toHaveValue('1.0');
    } finally {
      await app.close();
    }
  }));

test('文字卡背景：自定义底色、文字颜色和背景不透明度，预览与保存一致', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '新建文字卡', exact: true }).click();
      await page.getByRole('button', { name: /^图文素材：文字卡/ }).dblclick();
      const box = page.locator('.edit-monitor .edit-program-graphic').first();
      await expect(box).toHaveCSS('background-color', 'rgb(255, 225, 77)');

      // 系统取色器无法在测试里操作：直接给隐藏的取色输入框赋值并触发 change，等同于选好颜色后关闭取色器。
      const pick = async (index: number, color: string) =>
        page
          .locator('.graphic-color-input')
          .nth(index)
          .evaluate((input, value) => {
            (input as HTMLInputElement).value = value;
            input.dispatchEvent(new Event('change'));
          }, color);
      await pick(0, '#1a3b8f');
      await expect(
        page
          .getByRole('radiogroup', { name: '文字卡底色' })
          .getByRole('radio', { name: '自定义底色' }),
      ).toHaveAttribute('aria-checked', 'true');
      // 深色底自动配白字。
      await expect(box).toHaveCSS('background-color', 'rgb(26, 59, 143)');
      await expect(box).toHaveCSS('color', 'rgb(255, 255, 255)');

      await pick(1, '#ffd84d');
      await expect(box).toHaveCSS('color', 'rgb(255, 216, 77)');
      await page.getByRole('button', { name: '改回自动', exact: true }).click();
      await expect(box).toHaveCSS('color', 'rgb(255, 255, 255)');

      await page.getByLabel('背景不透明度').fill('0.3');
      await expect(page.locator('.graphic-editor')).toContainText('30% · 文字加描边');
      await expect(box).toHaveCSS('background-color', 'rgba(26, 59, 143, 0.3)');

      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const saved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document.graphics;
      }, f.video.id);
      expect(saved![0]).toMatchObject({
        color: 'custom',
        background: '#1A3B8F',
        backgroundOpacity: 0.3,
      });
      expect(saved![0].textColor).toBeUndefined();

      // 字体：选楷体，监视器上的文字跟着换，保存进图文；改回默认去掉字段。
      const fontSelect = page.getByLabel('图文字体');
      await selectOption(fontSelect, { label: '楷体' });
      await expect(box).toHaveCSS('font-family', /^"?KaiTi"?,/);
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const withFont = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document.graphics;
      }, f.video.id);
      expect(withFont![0].font).toBe('KaiTi');
      await selectOption(fontSelect, { value: '' });
      await expect(box).toHaveCSS('font-family', /^Arial,/);

      // 自定义位置：在监视器上拖动图文，图文跟着移动，记下中心；落点不再高亮。
      const outline = page.locator('.edit-monitor').getByRole('slider', { name: '图文位置' });
      const before = (await box.boundingBox())!;
      const start = (await outline.boundingBox())!;
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
      await page.mouse.down();
      await page.mouse.move(start.x + start.width / 2 - 120, start.y + start.height / 2 + 40, {
        steps: 6,
      });
      await page.mouse.up();
      await expect.poll(async () => before.x - (await box.boundingBox())!.x).toBeGreaterThan(100);
      const spots = page.getByRole('radiogroup', { name: '图文位置' });
      await expect(spots.getByRole('radio', { checked: true })).toHaveCount(0);
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const moved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document.graphics![0].center;
      }, f.video.id);
      expect(moved!.x).toBeLessThan(0.73);

      // 属性面板的迷你画面里也能拖动。
      const miniOutline = page.getByRole('slider', { name: '拖动图文位置' });
      // 属性面板前面改过样式，可能已经滚动；鼠标操作前先让迷你画面进入可见区域。
      await miniOutline.scrollIntoViewIfNeeded();
      const mini = (await miniOutline.boundingBox())!;
      const beforeMini = (await box.boundingBox())!;
      await page.mouse.move(mini.x + mini.width / 2, mini.y + mini.height / 2);
      await page.mouse.down();
      await page.mouse.move(mini.x + mini.width / 2, mini.y + mini.height / 2 - 30, { steps: 4 });
      await page.mouse.up();
      await expect
        .poll(async () => beforeMini.y - (await box.boundingBox())!.y)
        .toBeGreaterThan(20);

      // 点位置预设回到预设位置，自定义中心清掉。
      await spots.getByRole('radio', { name: '放在左上' }).click();
      await expect(spots.getByRole('radio', { name: '放在左上' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const preset = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document.graphics![0];
      }, f.video.id);
      expect(preset.position).toBe('top-left');
      expect(preset.center).toBeUndefined();
    } finally {
      await app.close();
    }
  }));

test('图文显示时间条：改时长调整结束时间，开始可对齐到播放头', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '新建角标', exact: true }).click();
      await page.getByRole('button', { name: /^图文素材：角标/ }).dblclick();
      const start = page.getByLabel('图文开始时间（秒）');
      const end = page.getByLabel('图文结束时间（秒）');
      const length = page.getByLabel('图文显示时长（秒）');
      await expect(start).toHaveValue('0.00');
      await expect(length).toHaveValue('4.00');

      await length.fill('2.5');
      await length.press('Enter');
      await expect(end).toHaveValue('2.50');

      // 播放头移到约 0.6 秒，再把开始对齐过去；结束不变，时长相应变短。
      await page
        .locator('.timeline-editor-time-area-interact')
        .click({ position: { x: 60, y: 10 } });
      await page.getByRole('button', { name: '开始设为播放头位置' }).click();
      const startValue = Number(await start.inputValue());
      expect(startValue).toBeGreaterThan(0.3);
      expect(startValue).toBeLessThan(1);
      await expect(end).toHaveValue('2.50');
      await expect(length).toHaveValue((2.5 - startValue).toFixed(2));
    } finally {
      await app.close();
    }
  }));

test('动态模板预设：左侧 4 张模板与监视器实时渲染文案及主题色，改参数立即更新', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const consoleErrors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();

      // 左侧 4 个内置动态模板缩略图都应通过沙箱脚本正确渲染文案与样式。
      const expectedPresets = [
        {
          id: 'preset-callout-card',
          selector: '#title',
          text: '关键结论一句话总结',
          accentSelector: '#badge',
          accentProp: 'background-color',
          accentValue: 'rgb(56, 189, 248)',
        },
        {
          id: 'preset-stat-highlight',
          selector: '#num',
          text: '5',
          accentSelector: '#num',
          accentProp: 'color',
          accentValue: 'rgb(239, 68, 68)',
        },
        {
          id: 'preset-chapter-banner',
          selector: '#title',
          text: '第一步：识别常见误区',
          accentSelector: '#num',
          accentProp: 'color',
          accentValue: 'rgb(245, 158, 11)',
        },
        {
          id: 'preset-lower-third',
          selector: '#name',
          text: '未来医生 Dr. Nova',
          accentSelector: '#accent',
          accentProp: 'background-color',
          accentValue: 'rgb(16, 185, 129)',
        },
      ];
      for (const preset of expectedPresets) {
        const frame = page.frameLocator(
          `.edit-graphic-preset [data-graphic="${preset.id}"] iframe`,
        );
        await expect(frame.locator(preset.selector)).toHaveText(preset.text);
        await expect(frame.locator(preset.accentSelector)).toHaveCSS(
          preset.accentProp,
          preset.accentValue,
        );
      }

      // 点击弹入要点卡添加到播放头（00:00.00），监视器与右侧迷你位置预览应立即可见并显示完整文案。
      await page.getByRole('button', { name: '添加动态模板：弹入要点卡' }).click();
      const monitorFrame = page.frameLocator('.edit-program-stage .edit-program-image iframe');
      await expect(monitorFrame.locator('#badge')).toHaveText('核心提醒');
      await expect(monitorFrame.locator('#title')).toHaveText('关键结论一句话总结');
      await expect
        .poll(async () =>
          Number(
            await monitorFrame
              .locator('#card')
              .evaluate((element) => getComputedStyle(element).opacity),
          ),
        )
        .toBeGreaterThan(0.5);

      const miniPreviewFrame = page.frameLocator(
        '.graphic-stage-canvas .edit-program-image iframe',
      );
      await expect(miniPreviewFrame.locator('#title')).toHaveText('关键结论一句话总结');

      // 修改右侧主标题参数，监视器与迷你预览 0ms 实时同步更新。
      const titleInput = page
        .locator('.edit-property-field', { hasText: '主标题' })
        .locator('input');
      await titleInput.fill('支架术后坚持规律服药');
      await expect(monitorFrame.locator('#title')).toHaveText('支架术后坚持规律服药');
      await expect(miniPreviewFrame.locator('#title')).toHaveText('支架术后坚持规律服药');

      const cspErrors = consoleErrors.filter((text) =>
        /Content Security Policy|Refused to/i.test(text),
      );
      expect(cspErrors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
