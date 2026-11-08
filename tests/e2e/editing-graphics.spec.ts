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

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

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
        .dragTo(graphicRows.nth(await rowIndex(2)), { targetPosition: { x: 40, y: 30 } });
      await page
        .getByRole('button', { name: /^图文素材：角标/ })
        .dragTo(graphicRows.nth(await rowIndex(1)), { targetPosition: { x: 40, y: 30 } });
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
        targetPosition: { x: 40, y: 30 },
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
