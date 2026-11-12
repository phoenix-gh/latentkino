import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';

async function makeTone(directory: string, seconds: number) {
  const path = join(directory, `tone-${seconds}.wav`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    path,
  ]);
  return path;
}

async function createVoice(page: Page, name: string) {
  await page.getByRole('button', { name: '共享素材', exact: true }).click();
  await page.getByRole('button', { name: '新建音色', exact: true }).click();
  const nameInput = page.getByRole('textbox', { name: '音色名称', exact: true });
  await nameInput.fill(name);
  await nameInput.blur();
}

async function openImportClip(page: Page) {
  await page.getByRole('button', { name: '新增音色版本', exact: true }).click();
  await page.getByRole('menuitem', { name: '导入音频或视频', exact: true }).click();
  return page.getByRole('dialog', { name: '截取参考音频', exact: true });
}

test('新建音色导入并截取', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const tone = await makeTone(f.root, 10);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await createVoice(page, '小美的声音');
      await queueOpenDialog(app, { paths: [tone] });
      const dialog = await openImportClip(page);

      await dialog.getByRole('spinbutton', { name: '起点（秒）', exact: true }).fill('2');
      await dialog.getByRole('spinbutton', { name: '终点（秒）', exact: true }).fill('7');
      await dialog.getByRole('button', { name: '确认截取', exact: true }).click();

      await expect(page.getByText('已添加音色版本')).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('.voice-version-row')).toHaveCount(1);
      const card = page.locator('.voice-asset-card').filter({ hasText: '小美的声音' });
      await expect(card).toContainText('0:05');
    } finally {
      await app.close();
    }
  }));

test('选区超过 30 秒时提示但可保存', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const tone = await makeTone(f.root, 40);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await createVoice(page, '长音色');
      await queueOpenDialog(app, { paths: [tone] });
      const dialog = await openImportClip(page);

      await dialog.getByRole('spinbutton', { name: '终点（秒）', exact: true }).fill('40');

      await expect(dialog.getByLabel('时长超出建议', { exact: true })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '确认截取', exact: true })).toBeEnabled();
    } finally {
      await app.close();
    }
  }));
