import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  createFrameFixture,
  seedResult,
  withContinuousFixture,
} from '../helpers/continuous-fixture';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog } from './helpers/native-dialogs';
import { selectOption } from './helpers/select';

async function makeTone(directory: string, name: string, seconds: number) {
  const path = join(directory, `${name}.wav`);
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-ac',
    '2',
    path,
  ]);
  return path;
}

test('共享素材支持上传与新建 BGM/音效，并在成片剪辑中直接选用', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(120000);
    const segment = fixture.projects.workspace(fixture.video.id).segments[0];
    const result = await seedResult(
      fixture,
      segment.id,
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
    );
    fixture.db.put(
      'segment',
      segment.id,
      {
        ...segment,
        adoptedResultId: result.id,
        adoptedSelection: { resultId: result.id, inUs: 0, outUs: 1_000_000 },
        continuityState: 'confirmed',
      },
      segment.revision,
    );

    const bgmPath = await makeTone(fixture.root, 'sunny-bgm', 35);
    const sfxPath = await makeTone(fixture.root, 'pop-sfx', 2);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      const pageErrors: string[] = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));

      // 1. 通过上传素材批量上传 BGM
      await page.getByRole('button', { name: '共享素材', exact: true }).click();
      await selectOption(page.getByLabel('上传素材类型', { exact: true }), 'bgm');
      await queueOpenDialog(app, { paths: [bgmPath] });
      await page.getByRole('button', { name: '上传素材', exact: true }).click();

      const bgmCard = page.locator('.voice-asset-card[data-asset-type="bgm"]').filter({
        hasText: 'sunny-bgm',
      });
      await expect(bgmCard).toBeVisible();
      await expect(bgmCard).toContainText('BGM');
      await expect(bgmCard).toContainText('0:35');
      // BGM 编辑页不应显示音色专属的语言与逐字文本字段
      await expect(page.getByLabel('音色语言', { exact: true })).toHaveCount(0);
      await expect(page.getByLabel('参考音频逐字文本', { exact: true })).toHaveCount(0);

      // 2. 通过「导入并截取音频/视频」新增版本，超过 30 秒不弹出音色建议警告
      await queueOpenDialog(app, { paths: [bgmPath] });
      await page.getByRole('button', { name: '新增音频版本', exact: true }).click();
      await page.getByRole('menuitem', { name: '导入并截取音频/视频', exact: true }).click();
      const clipDialog = page.getByRole('dialog', { name: '截取音频', exact: true });
      await expect(clipDialog).toBeVisible();
      await expect(
        clipDialog.getByRole('spinbutton', { name: '终点（秒）', exact: true }),
      ).toHaveValue('35');
      await expect(clipDialog.getByLabel('时长超出建议', { exact: true })).toHaveCount(0);
      await clipDialog.getByRole('spinbutton', { name: '终点（秒）', exact: true }).fill('12');
      await clipDialog.getByRole('button', { name: '确认截取', exact: true }).click();
      await expect(clipDialog).toHaveCount(0);
      await expect(page.locator('.voice-version-row')).toHaveCount(2);

      // 3. 新建音效并直接导入整条音频文件
      await page.getByRole('button', { name: '新建 BGM 或音效', exact: true }).click();
      await page.getByRole('menuitem', { name: '新建音效', exact: true }).click();
      const sfxEditor = page.getByRole('region', { name: '编辑音频 新音效', exact: true });
      await expect(sfxEditor).toBeVisible();
      const nameInput = sfxEditor.getByRole('textbox', { name: '素材名称', exact: true });
      await nameInput.fill('叮咚提示');
      await nameInput.blur();
      await expect(
        page.getByRole('region', { name: '编辑音频 叮咚提示', exact: true }),
      ).toBeVisible();
      await queueOpenDialog(app, { paths: [sfxPath] });
      await page.getByRole('button', { name: '新增音频版本', exact: true }).click();
      await page.getByRole('menuitem', { name: '直接导入音频', exact: true }).click();
      await expect(page.locator('.voice-version-row')).toHaveCount(1);
      const sfxCard = page.locator('.voice-asset-card[data-asset-type="sfx"]').filter({
        hasText: '叮咚提示',
      });
      await expect(sfxCard).toContainText('音效');
      await expect(sfxCard).toContainText('0:02');

      // 4. 进入成片剪辑，验证共享 BGM 与音效出现在素材栏，并可直接双击插入配乐/音效轨
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.getByRole('heading', { name: '成片剪辑', exact: true })).toBeVisible();
      await expect(page.getByText('项目 BGM / 音效', { exact: true })).toBeVisible();

      const sharedBgm = page.getByLabel('共享音频素材：sunny-bgm', { exact: true });
      const sharedSfx = page.getByLabel('共享音频素材：叮咚提示', { exact: true });
      await expect(sharedBgm).toBeVisible();
      await expect(sharedSfx).toBeVisible();

      await sharedBgm.dblclick();
      await expect(page.locator('.edit-timeline-clip.music')).toHaveCount(1);
      await expect(sharedBgm).toContainText('已用 ×1');

      // 在属性面板修改配乐片段名称，清空后回退到默认素材名
      const audioNameInput = page.getByRole('textbox', { name: '音频名称', exact: true });
      await expect(audioNameInput).toBeVisible();
      await audioNameInput.fill('开场轻快配乐');
      await audioNameInput.press('Enter');
      await expect(page.locator('.edit-timeline-clip.music')).toContainText('开场轻快配乐');
      await audioNameInput.fill('');
      await audioNameInput.press('Enter');
      await expect(page.locator('.edit-timeline-clip.music')).toContainText('sunny-bgm');

      await sharedSfx.dblclick();
      await expect(page.locator('.edit-timeline-clip.sfx')).toHaveCount(1);
      await expect(sharedSfx).toContainText('已用 ×1');

      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();

      // 5. 本地导入的音频素材可在素材栏中直接删除
      await queueOpenDialog(app, { paths: [sfxPath] });
      await page.getByRole('button', { name: '导入素材', exact: true }).click();
      await page.getByRole('menuitem', { name: '导入音频', exact: true }).click();
      const importedCard = page.getByLabel('音频素材：pop-sfx.wav', { exact: true });
      await expect(importedCard).toBeVisible();
      await importedCard.hover();
      await page.getByRole('button', { name: '删除音频素材：pop-sfx.wav', exact: true }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: '删除', exact: true })
        .click();
      await expect(importedCard).toHaveCount(0);

      expect(pageErrors).toEqual([]);
    } finally {
      await app.close();
    }
  }));
