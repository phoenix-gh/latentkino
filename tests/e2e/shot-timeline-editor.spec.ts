import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';

const SHOTS = [
  { start: 0, end: 2.5, text: '栗栗捧起松果，叮的一声。' },
  { start: 2.5, end: 4.5, text: '浣熊扑出。' },
  { start: 4.5, end: 5.5, text: '栗栗惊恐。' },
];

// 分镜段的镜头逐行编辑：改时间自动重排，插入、删除、拖动排序，右键插入景别与运镜。
test('镜头列表改时间后自动顺延，可插入删除、拖动排序，并能右键插入运镜', async () => {
  const data = mkdtempSync(join(tmpdir(), 'mk-timeline-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'P' });
  const video = projects.createVideo({ projectId: project.id, title: 'V' });
  db.put(
    'stage',
    'storyboard-plan',
    {
      videoId: video.id,
      stage: 'storyboard',
      content: [
        {
          title: '森林小路 · 捡到松果',
          description: '栗栗捡到松果被浣熊盯上',
          shots: SHOTS,
          transition: '接下一段',
          ambience: '林间鸟鸣',
          seconds: 5.5,
        },
      ],
      status: 'pending_confirmation',
      dependencyIds: [],
    },
    0,
    video.id,
  );
  db.close();
  const env: Record<string, string> = {
    ...(Object.fromEntries(
      Object.entries(process.env).filter(
        ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
      ),
    ) as Record<string, string>),
    MK_STUDIO_DATA: data,
    MK_STUDIO_TEST: '1',
  };
  const app = await electron.launch({ args: [process.env.MK_STUDIO_TEST_APP ?? '.'], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    const list = page.getByRole('list', { name: '镜头列表', exact: true });
    const rows = list.getByRole('listitem');
    await expect(rows).toHaveCount(3);
    await expect(page.getByLabel('镜头 1 开始（秒）')).toBeDisabled();
    // 声音写在镜头文字里，镜头下不再有单独的音效框；整段环境声在列表下方。
    await expect(page.getByLabel('镜头 1 画面', { exact: true })).toHaveText(
      '栗栗捧起松果，叮的一声。',
    );
    await expect(page.getByLabel('Shot 1 音效', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('环境声', { exact: true })).toHaveText('林间鸟鸣');
    await expect(page.getByLabel('衔接', { exact: true })).toHaveText('接下一段');

    // 第 1 个镜头延长到 3 秒，后面的镜头顺延，总时长跟着变。
    await page.getByLabel('镜头 1 结束（秒）').fill('3');
    await page.getByLabel('镜头 1 结束（秒）').press('Enter');
    await expect(page.getByLabel('镜头 2 开始（秒）')).toHaveValue('03');
    await expect(page.getByLabel('镜头 2 结束（秒）')).toHaveValue('05');
    await expect(page.getByLabel('镜头 3 结束（秒）')).toHaveValue('06');
    await expect(page.getByLabel('时长（秒）')).toHaveValue('6');

    // 时间框有焦点时滚轮按 0.1 秒调整：向上滚增加，向下滚减少，后面的镜头跟着顺延。
    const firstEnd = page.getByLabel('镜头 1 结束（秒）');
    await firstEnd.focus();
    await firstEnd.hover();
    await page.mouse.wheel(0, -100);
    await expect(firstEnd).toHaveValue('03.1');
    await expect(page.getByLabel('镜头 2 开始（秒）')).toHaveValue('03.1');
    await page.mouse.wheel(0, 100);
    await expect(firstEnd).toHaveValue('03');
    await expect(page.getByLabel('时长（秒）')).toHaveValue('6');

    // 插入一个 2 秒的空镜头，空镜头直接删除。
    await rows.nth(0).hover();
    await page.getByRole('button', { name: '在镜头 1 下方插入镜头', exact: true }).click();
    await expect(rows).toHaveCount(4);
    await expect(page.getByLabel('镜头 2 结束（秒）')).toHaveValue('05');
    await expect(page.getByLabel('时长（秒）')).toHaveValue('8');
    await rows.nth(1).hover();
    await page.getByRole('button', { name: '删除镜头 2', exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(page.getByLabel('时长（秒）')).toHaveValue('6');

    // 有内容的镜头删除前要确认，取消后保持不变。
    await rows.nth(1).hover();
    await page.getByRole('button', { name: '删除镜头 2', exact: true }).click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('删除镜头 2？');
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await expect(rows).toHaveCount(3);

    // 把第 3 个镜头拖到最前面，每个镜头保持自己的时长重新排时间。
    await rows.nth(2).hover();
    await page
      .getByRole('button', { name: '拖动调整镜头 3 顺序', exact: true })
      .dragTo(rows.nth(0));
    await expect(page.getByLabel('镜头 1 画面', { exact: true })).toHaveText('栗栗惊恐。');
    await expect(page.getByLabel('镜头 1 结束（秒）')).toHaveValue('01');
    await expect(page.getByLabel('镜头 3 结束（秒）')).toHaveValue('06');

    // 右键打开选择器：光标移到右键处，选择器放在光标行下方，不遮住这一行。
    const firstShot = page.getByLabel('镜头 1 画面', { exact: true });
    const shotBox = (await firstShot.boundingBox())!;
    await firstShot.click({ button: 'right', position: { x: 2, y: shotBox.height / 2 } });
    const picker = page.getByRole('dialog', { name: '插入景别与运镜', exact: true });
    await expect(picker).toBeVisible();
    const pickerBox = (await picker.boundingBox())!;
    const lineBox = (await firstShot.locator('p').first().boundingBox())!;
    expect(pickerBox.y).toBeGreaterThanOrEqual(lineBox.y + lineBox.height - 1);
    expect(pickerBox.y).toBeLessThan(lineBox.y + lineBox.height + 12);

    // 插入后选择器不关闭，可以连续插入；光标移动后插入跟着新的光标。
    await picker.getByRole('tab', { name: '运镜', exact: true }).click();
    await picker.getByRole('button', { name: '跟拍', exact: true }).click();
    await expect(picker).toBeVisible();
    await expect(firstShot).toHaveText('镜头向右跟拍，栗栗惊恐。');
    await page.keyboard.press('End');
    await picker.getByRole('button', { name: '推近', exact: true }).click();
    await expect(picker).toBeVisible();
    await expect(firstShot).toHaveText(/^镜头向右跟拍，栗栗惊恐。镜头.+$/);
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);

    // 左键点选择器以外的地方（包括编辑器本身）就关闭。
    await firstShot.click({ button: 'right' });
    await expect(picker).toBeVisible();
    await firstShot.click();
    await expect(picker).toHaveCount(0);

    // 镜头行靠近窗口底部时，选择器翻到光标行上方，完整显示且不遮住这一行。
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1400, 560);
    });
    await firstShot.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    const bottomLine = (await firstShot.locator('p').first().boundingBox())!;
    await firstShot.click({ button: 'right', position: { x: 2, y: 8 } });
    await expect(picker).toBeVisible();
    const flipped = (await picker.boundingBox())!;
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    if (bottomLine.y + bottomLine.height + flipped.height + 12 > viewportHeight) {
      expect(flipped.y + flipped.height).toBeLessThanOrEqual(bottomLine.y + 1);
      expect(flipped.y + flipped.height).toBeGreaterThan(bottomLine.y - 12);
    } else {
      expect(flipped.y).toBeGreaterThanOrEqual(bottomLine.y + bottomLine.height - 1);
    }
    expect(flipped.y + flipped.height).toBeLessThanOrEqual(viewportHeight);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
