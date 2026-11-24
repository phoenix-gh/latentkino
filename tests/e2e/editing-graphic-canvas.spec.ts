import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createFrameFixture,
  seedResult,
  withContinuousFixture,
} from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { answerConfirmation } from './helpers/confirmation';
import { queueOpenDialog } from './helpers/native-dialogs';
import { readPng } from './helpers/png';
import type { EditDocument, EditOutput } from '../../src/features/editing/types';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { selectOption } from './helpers/select';

test('切换成片画幅后子画布仍为 80%，可以拖动并保存', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const settings = page.getByRole('button', { name: '画布设置', exact: true });
      const outputRatio = page.getByRole('combobox', { name: '输出画幅' });
      await settings.click();
      await selectOption(outputRatio, '9:16');
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '自定义图文' }).click();
      const editor = page.getByRole('dialog', { name: '编辑子画布' });
      await editor.getByLabel('画布宽度').fill('90');
      await editor.getByLabel('画布高度').fill('160');
      await editor.getByLabel('画布高度').blur();
      await editor.getByRole('button', { name: '分隔线', exact: true }).click();
      await editor.getByRole('button', { name: '应用图文' }).click();
      await settings.click();
      await selectOption(outputRatio, '16:9');
      await page.getByRole('button', { name: /^图文素材：自定义图文/ }).click();
      await expect(page.getByRole('slider', { name: '图片大小' })).toHaveValue('0.8');
      const stage = (await page.locator('.graphic-stage-canvas').boundingBox())!;
      const outline = (await page.getByRole('slider', { name: '拖动图文位置' }).boundingBox())!;
      expect(outline.height / stage.height).toBeCloseTo(0.8, 2);
      const x = outline.x + outline.width * 0.3;
      const y = outline.y + outline.height * 0.3;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 15, y + 5, { steps: 4 });
      await page.mouse.up();
      await page.getByRole('button', { name: '保存剪辑' }).click();
      await expect(page.getByRole('button', { name: '保存剪辑' })).toBeDisabled();
      const saved = fixture.db.list<EditDocument>('edit', fixture.video.id)[0];
      expect(saved.graphicLibrary?.[0].canvasScale).toBe(0.8);
      expect(saved.graphicLibrary?.[0].center?.y).toBeGreaterThanOrEqual(0.4);
    } finally {
      await app.close();
    }
  }));

test('子画布保留本地和项目 JPEG 的显示比例，100% 时完整贴合画面宽度', async () =>
  withContinuousFixture(async (fixture) => {
    const path = resolve('tests/fixtures/visuals/portrait-exif-6.jpg');
    const portrait = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'other',
      name: '竖图',
    });
    await fixture.assets.addVersion(portrait.id, path);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '自定义图文' }).click();
      const editor = page.getByRole('dialog', { name: '编辑子画布' });
      await editor.getByRole('button', { name: '项目素材' }).click();
      await page.getByRole('button', { name: '竖图', exact: true }).click();
      await expect(editor.getByLabel('图层', { exact: true })).toContainText('竖图');
      await queueOpenDialog(app, { paths: [path] });
      await editor.getByRole('button', { name: '本地图片' }).click();
      await expect(editor.getByLabel('图层', { exact: true })).toContainText('portrait-exif-6.jpg');
      await editor.getByRole('button', { name: '应用图文' }).click();
      const size = page.getByRole('slider', { name: '图片大小' });
      await size.press('End');
      await expect(size).toHaveValue('1');
      const preview = page.locator('.graphic-stage-canvas');
      const image = preview.locator('.edit-program-image');
      const bounds = (await preview.boundingBox())!;
      const picture = (await image.boundingBox())!;
      expect(picture.x).toBeCloseTo(bounds.x, 0);
      expect(picture.width).toBeCloseTo(bounds.width, 0);
      await page.getByRole('button', { name: '保存剪辑' }).click();
      await expect
        .poll(
          () =>
            fixture.db.list<EditDocument>('edit', fixture.video.id)[0]?.graphicLibrary?.[0].canvas
              ?.layers,
        )
        .toMatchObject([
          { kind: 'image', aspect: 0.5 },
          { kind: 'image', aspect: 0.5 },
        ]);
    } finally {
      await app.close();
    }
  }));

test('英文界面通过浮动提示显示子画布图片加载错误', async () =>
  withContinuousFixture(async (fixture) => {
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'other',
      name: 'Unreadable logo',
    });
    const path = join(fixture.root, 'unreadable.png');
    writeFileSync(path, 'invalid image');
    await fixture.assets.addVersion(asset.id, path);
    const app = await launchDesktop(fixture.root, 'en-US');
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: 'Video editor', exact: true }).click();
      await page.getByRole('tab', { name: /^Graphics/ }).click();
      await page.getByRole('button', { name: 'New graphic', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Custom graphic', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Edit graphic canvas', exact: true });
      await editor.getByRole('button', { name: 'Project assets' }).click();
      await page.getByRole('button', { name: 'Unreadable logo' }).click();
      const notice = page.getByText('Image failed to load.', { exact: true });
      await expect(notice).toBeVisible();
      await expect(notice).toBeHidden({ timeout: 10000 });
      await expect(editor).toBeVisible();
    } finally {
      await app.close();
    }
  }));

test('子画布组合图文，保存、单独编辑时间轴副本并透明叠加到导出视频', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(180000);
    const videoId = fixture.video.id;
    const segment = fixture.projects.workspace(videoId).segments[0];
    const source = await seedResult(
      fixture,
      segment.id,
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: false }),
    );
    fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        adoptedResultId: source.id,
        adoptedSelection: { resultId: source.id, inUs: 0, outUs: 1000000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );
    const logo = fixture.assets.create({
      projectId: fixture.project.id,
      type: 'other',
      name: '系列标志',
    });
    await fixture.assets.addVersion(logo.id, resolve('tests/fixtures/visuals/character.png'));
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '自定义图文', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑子画布', exact: true });
      await expect(editor.getByRole('button', { name: '应用图文' })).toBeDisabled();
      await editor.getByLabel('图文名称').fill('系列题头');
      await editor.getByRole('button', { name: '项目素材' }).click();
      await page.getByRole('button', { name: '系列标志', exact: true }).click();
      await editor.getByRole('button', { name: '分隔线', exact: true }).click();
      await editor.getByLabel('图层宽度').fill('75');
      await editor.getByLabel('图层宽度').blur();
      await editor.getByLabel('颜色').fill('#00ff00');
      await editor.getByRole('button', { name: '添加文字' }).click();
      await editor.getByLabel('文字内容').fill('EP 03');
      await editor.getByLabel('X', { exact: true }).fill('600');
      await editor.getByLabel('X', { exact: true }).blur();
      // 在画布上的实际坐标拖动文字，属性面板应随之更新。
      const paper = await editor.locator('.graphic-canvas-paper').boundingBox();
      const scale = paper!.width / 1080;
      const x = paper!.x + 630 * scale;
      const y = paper!.y + 78 * scale;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 25 * scale, y + 15 * scale, { steps: 5 });
      await page.mouse.up();
      await expect
        .poll(async () => Number(await editor.getByLabel('X', { exact: true }).inputValue()))
        .toBeGreaterThan(600);
      await page.mouse.dblclick(x + 25 * scale, y + 15 * scale);
      await editor
        .getByRole('textbox', { name: '画布文字', exact: true })
        .fill('EP 03 · Showtime!');
      await editor.getByRole('textbox', { name: '画布文字', exact: true }).press('Control+Enter');
      await editor.getByRole('button', { name: '应用图文' }).click();
      const card = page.getByRole('button', { name: '图文素材：自定义图文 系列题头', exact: true });
      await card.hover();
      await page.getByRole('button', { name: '编辑子画布：系列题头', exact: true }).click();
      await expect(editor.getByLabel('文字内容')).toHaveValue('EP 03 · Showtime!');
      // 数值仍在输入框中，尚未失焦时按 Escape 也得经过放弃确认。
      await editor.getByLabel('画布宽度').fill('1000');
      await editor.getByLabel('画布宽度').press('Escape');
      await answerConfirmation(page, false);
      await expect(editor.getByLabel('画布宽度')).toHaveValue('1000');
      await queueOpenDialog(app, { paths: [resolve('tests/fixtures/visuals/forest.png')] });
      await editor.getByRole('button', { name: '本地图片' }).click();
      await expect(editor.getByRole('combobox', { name: '图层', exact: true })).toContainText(
        'forest.png',
      );
      const local = fixture.db.list<{ fileId: string }>('edit_canvas_render', videoId).at(-1)!;
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await answerConfirmation(page, true);
      await expect.poll(() => fixture.db.get('file', local.fileId)).toBeUndefined();
      await card.dblclick();
      await page.getByRole('button', { name: '选择图文：系列题头', exact: true }).dblclick();
      await expect(editor.getByLabel('文字内容')).toHaveValue('EP 03 · Showtime!');
      await editor.getByLabel('文字内容').fill('EP 04');
      await editor.getByRole('button', { name: '应用图文' }).click();
      await expect(editor).toHaveCount(0);
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect
        .poll(
          () => fixture.db.list<EditDocument>('edit', videoId)[0]?.graphics?.[0]?.canvas?.layers[2],
        )
        .toMatchObject({ text: 'EP 04' });
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const saved = fixture.db.list<EditDocument>('edit', videoId)[0];
      const asset = saved.graphicLibrary![0];
      const clip = saved.graphics![0];
      expect(asset.canvas?.layers.map((layer) => layer.kind)).toEqual(['image', 'line', 'text']);
      expect(asset.canvas?.layers[2]).toMatchObject({ text: 'EP 03 · Showtime!' });
      expect(clip.canvas?.layers[2]).toMatchObject({ text: 'EP 04' });
      expect(asset.image?.fileId).not.toBe(clip.image?.fileId);
      const preview = readPng(readFileSync(fixture.assets.media.resolve(clip.image!.fileId)));
      expect(preview.pixel(350, 100)).toEqual([0, 255, 0]);

      await page.reload();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await card.click();
      await page.getByRole('button', { name: '编辑子画布', exact: true }).click();
      await expect(editor.getByLabel('文字内容')).toHaveValue('EP 03 · Showtime!');
      // 剪辑文档已经保存，只有尚未失焦的数字输入需要触发应用级保护。
      await editor.getByLabel('画布高度').fill('300');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await answerConfirmation(page, false);
      await expect(editor.getByLabel('画布高度')).toHaveValue('300');
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await answerConfirmation(page, true);

      const outputId = await page.evaluate(
        async ({ videoId, revision }) => {
          const result = await window.studio.editing.render({
            videoId,
            expectedRevision: revision,
            purpose: 'export',
          });
          if (!result.ok) throw Error(result.error.message);
          return result.value.id;
        },
        { videoId, revision: saved.revision },
      );
      const output = () => fixture.db.require<EditOutput>('edit_output', outputId);
      await expect.poll(() => output().status, { timeout: 30000 }).toBe('succeeded');
      const frame = join(fixture.root, 'canvas-check.png');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-ss',
        '0.4',
        '-i',
        fixture.assets.media.resolve(output().fileId!),
        '-frames:v',
        '1',
        frame,
      ]);
      const png = readPng(readFileSync(frame));
      // 主片是纯红；绿色分隔线出现在画布范围内，旁边的透明像素仍显示红色底片。
      let green = 0;
      let red = 0;
      for (let y = 6; y < 34; y++)
        for (let x = 12; x < 125; x++) {
          const [r, g, b] = png.pixel(x, y);
          if (g > 130 && r < 80 && b < 80) green++;
          if (r > 160 && g < 60 && b < 60) red++;
        }
      expect(green).toBeGreaterThan(50);
      expect(red).toBeGreaterThan(500);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));

test('子画布图层支持六向对齐，并能吸附、自由拖动和临时跳过吸附', async () =>
  withContinuousFixture(async (fixture) => {
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('tab', { name: /^图文/ }).click();
      await page.getByRole('button', { name: '新建图文' }).click();
      await page.getByRole('menuitem', { name: '自定义图文', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑子画布', exact: true });
      const button = (name: string) => editor.getByRole('button', { name, exact: true });
      const field = (name: string) => editor.getByLabel(name, { exact: true });
      async function setField(name: string, value: number) {
        await field(name).fill(String(value));
        await field(name).blur();
      }
      await button('分隔线').click();
      await setField('图层宽度', 120);
      await setField('图层高度', 70);
      for (const [command, axis, expected] of [
        ['左对齐', 'X', '0'],
        ['右对齐', 'X', '960'],
        ['水平居中', 'X', '480'],
        ['顶部对齐', 'Y', '0'],
        ['底部对齐', 'Y', '210'],
        ['垂直居中', 'Y', '105'],
      ]) {
        await button(command).click();
        await expect(field(axis)).toHaveValue(expected);
      }
      await button('分隔线').click();
      await setField('图层宽度', 84);
      await setField('图层高度', 36);
      await setField('X', 140);
      await setField('Y', 20);
      const paper = editor.locator('.graphic-canvas-paper');
      const bounds = (await paper.boundingBox())!;
      const scale = bounds.width / 1080;
      // 以屏幕像素指定距目标的偏差，覆盖缩放预览，不依赖窗口原生分辨率。
      async function dragNear(targetX: number, targetY: number) {
        const startX = Number(await field('X').inputValue());
        const startY = Number(await field('Y').inputValue());
        const grabX = bounds.x + 22 * scale;
        const grabY = bounds.y + 14 * scale;
        await page.mouse.move(grabX + startX * scale, grabY + startY * scale);
        await page.mouse.down();
        await page.mouse.move(grabX + targetX * scale + 3, grabY + targetY * scale + 2, {
          steps: 5,
        });
      }
      const guides = paper.locator('.graphic-canvas-guide');
      await dragNear(480, 105);
      await expect(guides).toHaveCount(2);
      await page.mouse.up();
      await expect(field('X')).toHaveValue('480');
      await expect(field('Y')).toHaveValue('105');
      await expect(guides).toHaveCount(0);

      await button('吸附').click();
      await dragNear(0, 0);
      await expect(guides).toHaveCount(0);
      await page.mouse.up();
      expect(Number(await field('X').inputValue())).toBeGreaterThan(1);
      expect(Number(await field('Y').inputValue())).toBeGreaterThan(1);
      await button('吸附').click();
      await page.keyboard.down('Alt');
      await dragNear(480, 105);
      await expect(guides).toHaveCount(0);
      await page.mouse.up();
      await page.keyboard.up('Alt');
      expect(Number(await field('X').inputValue())).toBeGreaterThan(481);

      await dragNear(0, 0);
      await expect(guides).toHaveCount(2);
      await page.mouse.up();
      await expect(field('X')).toHaveValue('0');
      await expect(field('Y')).toHaveValue('0');
      await button('添加文字').click();
      await field('文字内容').fill('上\n中\n下');
      await setField('字号', 40);
      await button('垂直居中').click();
      await expect(field('Y')).toHaveValue('71');
    } finally {
      await app.close();
    }
  }));
