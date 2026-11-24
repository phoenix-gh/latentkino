import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { launchDesktop } from './helpers/desktop';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function adoptVideo(f: Fixture) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const path = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false });
  const adopted = await seedResult(f, segment.id, path);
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

test('双语字幕位置：在竖屏预览拖动整轨、按句微调、撤销并保存', async () =>
  withContinuousFixture(async (fixture) => {
    await adoptVideo(fixture);
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    const document = editor.get(fixture.video.id).document;
    editor.save({
      ...document,
      canvas: { ratio: '9:16', scale: 1, x: 0.5, y: 0.5 },
      translationTrack: { language: 'zh-Hans' },
      subtitles: [
        { id: 's', text: 'Hello', startUs: 0, endUs: 1000000 },
        { id: 't', text: '你好', track: 'translation', startUs: 0, endUs: 1000000 },
      ],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('button', { name: '选择字幕：你好', exact: true }).click();
      const fieldX = page.getByLabel('水平位置（%）', { exact: true });
      const fieldY = page.getByLabel('垂直位置（%）', { exact: true });
      const stage = page.locator('.edit-program-stage');
      const translation = stage.locator('.edit-program-subtitle-box').filter({ hasText: '你好' });
      const original = stage.locator('.edit-program-subtitle-box').filter({ hasText: 'Hello' });
      await translation.hover();
      const originalBox = await original.boundingBox();
      const start = (await translation.boundingBox())!;
      const frame = (await stage.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(
        start.x + start.width / 2 + frame.width * 0.15,
        start.y + start.height / 2 - frame.height * 0.25,
        { steps: 3 },
      );
      await page.mouse.up();
      // 测试成片的短边只有 90 像素，落点取整一像素就对应约 1 个百分点。
      await expect
        .poll(async () => Math.abs(Number(await fieldX.inputValue()) - 65))
        .toBeLessThan(1.6);
      const trackX = Number(await fieldX.inputValue());
      const trackY = await fieldY.inputValue();
      expect(Number(trackY)).toBeGreaterThan(60);
      expect(Number(trackY)).toBeLessThan(75);
      expect(await original.boundingBox()).toEqual(originalBox);
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await expect(fieldX).toHaveValue('');
      await expect(fieldY).toHaveValue('');
      await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
      await expect(fieldY).toHaveValue(trackY);
      await page.getByRole('radio', { name: '只改这条' }).click();
      await fieldY.fill('35');
      await fieldY.press('Enter');
      const positioned = (await translation.boundingBox())!;
      expect(
        Math.abs(positioned.y + positioned.height - frame.y - frame.height * 0.35),
      ).toBeLessThan(3);
      await page.getByRole('button', { name: '重置位置' }).click();
      await expect(fieldY).toHaveValue(trackY);
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await expect(fieldY).toHaveValue('35');
      await page.getByRole('button', { name: '保存剪辑' }).click();
      await expect(page.getByRole('button', { name: '保存剪辑' })).toBeDisabled();
      const saved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw new Error(state.error.message);
        return state.value.document;
      }, fixture.video.id);
      expect(saved.subtitleStyle).toBeUndefined();
      expect(Math.round(saved.translationTrack!.style!.positionX! * 100)).toBe(trackX);
      expect(saved.subtitles?.find((cue) => cue.id === 't')?.style).toEqual({ positionY: 0.35 });
    } finally {
      await app.close();
    }
  }));

test('字幕样式：设置本视频默认背景和宽度，单条字幕覆盖背景，监视器预览与保存一致', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(f);
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    editor.save({
      ...editor.get(f.video.id).document,
      subtitles: [
        { id: 's1', startUs: 0, endUs: 500000, text: 'First line' },
        { id: 's2', startUs: 500000, endUs: 1000000, text: 'Second line' },
      ],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      const blocks = page.locator('.edit-timeline-clip.subtitle');
      const box = page.locator('.edit-monitor .edit-program-subtitle-box');
      const scope = page.getByRole('radiogroup', { name: '字幕样式范围' });

      // 第一条：在「本视频默认」里设黑色背景、宽度 60%，两条字幕都跟着变。
      await blocks.first().click();
      await expect(scope.getByRole('radio', { name: '本视频默认' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await page.getByRole('radio', { name: '黑色背景' }).click();
      await page.getByLabel('字幕最大宽度').fill('0.6');
      await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
      const stage = (await page.locator('.edit-program-stage').boundingBox())!;
      const area = (await page.locator('.edit-monitor .edit-program-subtitle').boundingBox())!;
      expect(Math.abs(area.width - stage.width * 0.6)).toBeLessThanOrEqual(2);
      // 背景框只包住文字（宽度取最长一行），不撑满最大宽度。
      expect((await box.boundingBox())!.width).toBeLessThan(area.width);
      // 背景圆角：默认直角，拉满后两端是半圆（圆角 = 单行框高的一半）。
      await expect(box).toHaveCSS('border-top-left-radius', '0px');
      await page.getByLabel('字幕背景圆角').fill('1');
      const rounded = (await box.boundingBox())!;
      const radius = await box.evaluate((element) =>
        parseFloat(getComputedStyle(element).borderTopLeftRadius),
      );
      expect(Math.abs(radius - rounded.height / 2)).toBeLessThanOrEqual(1);

      // 第二条：只改这条，背景换成白色；第一条仍是默认的黑色。
      await blocks.nth(1).click();
      await expect(page.locator('.edit-monitor .edit-program-subtitle')).toHaveText('Second line');
      await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
      await scope.getByRole('radio', { name: '只改这条' }).click();
      await page.getByRole('radio', { name: '白色背景' }).click();
      await expect(box).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.6)');
      await blocks.first().click();
      await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
      // 再看第二条：默认打开「只改这条」，回到「本视频默认」时提示它单独设了背景。
      await blocks.nth(1).click();
      await expect(scope.getByRole('radio', { name: '只改这条' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await scope.getByRole('radio', { name: '本视频默认' }).click();
      await expect(page.locator('.subtitle-style')).toContainText('这条字幕单独设置了背景');

      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const saved = await page.evaluate(async (videoId) => {
        const state = await window.studio.editing.get({ videoId });
        if (!state.ok) throw Error(state.error.message);
        return state.value.document;
      }, f.video.id);
      expect(saved.subtitleStyle).toEqual({
        maxWidth: 0.6,
        background: '#000000',
        backgroundRadius: 1,
      });
      expect(saved.subtitles!.map((item) => item.style)).toEqual([
        undefined,
        { background: '#FFFFFF' },
      ]);

      // 恢复为本视频默认：去掉这条的单独设置。
      await scope.getByRole('radio', { name: '只改这条' }).click();
      await page.getByRole('button', { name: '恢复为本视频默认' }).click();
      await expect(box).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
