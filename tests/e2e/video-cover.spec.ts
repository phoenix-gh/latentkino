/**
 * 以图片提示词为核心的多平台封面与发布工作台 E2E（对齐图片生成工具素材 @ 引用）：
 * - 封面设计预设切换、自定义预设提示词保存与恢复默认、封面生图提示词编辑与撤销重做；
 * - 添加项目素材、上传本地参考图、在提示词中 @ 引用素材并移除参考图时同步清理引用；
 * - 成品封面版本切换、系列风格模板、采用与原生另存为导出；
 * - 5 平台切换、实时字数校验（视频号 6–16 字、小红书 ≤ 20 字、抖音 9:16、B 站 4:3）与独立导入封面；
 * - YouTube 多语言翻译视图与复制；满屏不滚动两栏底部对齐。
 */
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';
import { CoverService } from '../../src/features/cover/service';
import type { Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];
const FOREST = resolve('tests/fixtures/visuals/forest.png');

function storyboardMode(fixture: Fixture) {
  const old = fixture.db.require<Video>('video', fixture.video.id);
  fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
}

function coverService(fixture: Fixture) {
  return new CoverService(
    fixture.db,
    fixture.projects,
    fixture.assets,
    {} as never,
    {} as never,
    {} as never,
  );
}

async function openCover(page: Page) {
  await page.getByRole('button', { name: '发布视频', exact: true }).click();
  await expect(page.getByRole('img', { name: '封面预览' })).toBeVisible();
}

async function setPromptText(page: Page, text: string) {
  const editor = page.getByRole('textbox', { name: '封面生图提示词' });
  await editor.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Backspace');
  if (text) await page.keyboard.type(text);
}

test('AI 设计弹窗选择预设、修改恢复与新增删除自定义预设，以及生图提示词撤销重做', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);

      // 点击「AI 设计」弹出预设选择与提示词编辑窗口：左侧列表，右侧直接修改提示词。
      await page.getByRole('button', { name: 'AI 设计', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'AI 设计封面 · YouTube (16:9)' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: /爆款强对比/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(dialog.getByRole('button', { name: '开始设计', exact: true })).toBeEnabled();

      // 切换到「电影海报」，修改预设提示词并保存，再恢复默认。
      await dialog.getByRole('button', { name: '电影海报', exact: true }).click();
      const presetInput = dialog.getByLabel('预设设计提示词', { exact: true });
      await presetInput.fill('自定义暖色调 3D 电影海报设计规则');
      await dialog.getByRole('button', { name: '保存预设', exact: true }).click();
      await expect(page.getByText('已保存「电影海报」预设提示词。')).toBeVisible();
      await expect
        .poll(
          () =>
            fixture.projects
              .workspace(fixture.video.id)
              .project.coverTemplate?.designPresets?.find((item) => item.id === 'movie-poster')
              ?.prompt,
        )
        .toBe('自定义暖色调 3D 电影海报设计规则');

      await dialog.getByRole('button', { name: '恢复默认', exact: true }).click();
      await expect(presetInput).toHaveValue(/动画电影海报构图/);

      // 新增自定义预设并删除。
      await dialog.getByRole('button', { name: '新增预设', exact: true }).click();
      await dialog.getByLabel('预设名称', { exact: true }).fill('国风水墨海报');
      await dialog.getByLabel('简要说明', { exact: true }).fill('水墨留白配毛笔标题');
      await presetInput.fill('宣纸水墨留白构图，毛笔大字主标题配朱红印章角标。');
      await dialog.getByRole('button', { name: '保存预设', exact: true }).click();
      await expect(page.getByText('已新增「国风水墨海报」封面预设。')).toBeVisible();
      await expect(dialog.getByRole('button', { name: /国风水墨海报/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      await dialog.getByRole('button', { name: '删除', exact: true }).click();
      const confirm = page.getByRole('alertdialog', { name: '删除预设' });
      await confirm.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByText('已删除预设「国风水墨海报」。')).toBeVisible();
      await expect(dialog.getByRole('button', { name: /国风水墨海报/ })).toHaveCount(0);

      await page
        .getByRole('button', { name: '关闭AI 设计封面 · YouTube (16:9)', exact: true })
        .click();
      await expect(dialog).toHaveCount(0);

      const promptBox = page.getByRole('textbox', { name: '封面生图提示词' });
      await expect(page.getByRole('button', { name: 'AI 生成封面', exact: true })).toBeDisabled();
      await setPromptText(page, '16:9 横版卡通封面：大字 "WHO STOLE THE CAKE?"');
      await expect(page.getByRole('button', { name: 'AI 生成封面', exact: true })).toBeEnabled();
      await expect
        .poll(
          () =>
            fixture.db.require<Video>('video', fixture.video.id).cover?.platforms?.youtube
              ?.imagePrompt,
        )
        .toBe('16:9 横版卡通封面：大字 "WHO STOLE THE CAKE?"');

      await page.getByRole('button', { name: '撤销封面修改', exact: true }).click();
      await expect(promptBox).toHaveText('');
      await page.getByRole('button', { name: '重做封面修改', exact: true }).click();
      await expect(promptBox).toContainText('WHO STOLE THE CAKE?');
      await expect
        .poll(
          () =>
            fixture.db.require<Video>('video', fixture.video.id).cover?.platforms?.youtube
              ?.imagePrompt,
        )
        .toBe('16:9 横版卡通封面：大字 "WHO STOLE THE CAKE?"');

      await page.reload();
      await openCover(page);
      await expect(promptBox).toContainText('WHO STOLE THE CAKE?');
    } finally {
      await app.close();
    }
  }));

test('添加项目素材、上传本地参考图、在提示词中 @ 引用并同步移除', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const leo = fixture.assets.create({
      projectId: fixture.project.id,
      videoId: fixture.video.id,
      type: 'character',
      name: 'Leo',
      brief: '男孩',
    });
    const leoVersion = await fixture.assets.addVersion(leo.id, FOREST);

    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);

      // 1) 点击「+ 添加参考素材」从项目素材多选添加 Leo，点击缩略图可放大预览，再在提示词中输入 @ 引用。
      await page.getByRole('button', { name: '添加参考素材', exact: true }).click();
      const picker = page.getByRole('dialog', { name: '选择参考素材' });
      await expect(picker).toBeVisible();
      await picker.getByRole('button', { name: '选择素材 Leo', exact: true }).click();
      await picker.getByRole('button', { name: '加入所选 (1)', exact: true }).click();
      const refs = page.getByLabel('封面参考素材');
      await expect(refs.getByText('Leo')).toBeVisible();

      // 点击已添加素材缩略图弹出放大预览窗口。
      await refs.getByRole('button', { name: '查看大图 Leo', exact: true }).click();
      const previewModal = page.getByRole('dialog', { name: '素材预览：Leo' });
      await expect(previewModal).toBeVisible();
      await expect(
        previewModal.getByRole('button', { name: '放大图片', exact: true }),
      ).toBeVisible();
      await page.getByRole('button', { name: '关闭素材预览：Leo', exact: true }).click();
      await expect(previewModal).toHaveCount(0);

      const editor = page.getByRole('textbox', { name: '封面生图提示词' });
      await editor.click();
      await page.keyboard.type('封面主角 ');
      await page.keyboard.type('@');
      const menu = page.getByRole('listbox', { name: '选择引用素材' });
      await expect(menu.getByRole('option', { name: '@Leo' })).toBeVisible();
      await menu.getByRole('option', { name: '@Leo' }).click();
      await expect
        .poll(
          () =>
            fixture.db.require<Video>('video', fixture.video.id).cover?.platforms?.youtube
              ?.imagePrompt,
        )
        .toContain(`@[Leo](${leoVersion.id})`);

      // 2) 通过「添加参考素材 -> 本地上传」上传本地参考图，显示为 图2 · forest.png。
      await page.getByRole('button', { name: '添加参考素材', exact: true }).click();
      await queueOpenDialog(app, { paths: [FOREST] });
      await picker.getByRole('button', { name: '本地上传', exact: true }).click();
      await expect(refs.getByText('图2')).toBeVisible();
      await expect(refs.getByText('forest.png')).toBeVisible();

      // 3) 移除 Leo 参考图，提示词里的 @[Leo](...) 标签同步清理。
      await refs.getByRole('button', { name: '移除参考图 Leo' }).click();
      await expect(refs.getByText('Leo')).toHaveCount(0);
      await expect
        .poll(
          () =>
            fixture.db.require<Video>('video', fixture.video.id).cover?.platforms?.youtube
              ?.imagePrompt,
        )
        .not.toContain(leoVersion.id);

      // 安全区与生图模型控件正常工作。
      await expect(page.getByLabel('生图模型', { exact: true })).toHaveValue('');
      const safeToggle = page.getByRole('button', { name: '安全区' });
      await safeToggle.click();
      await expect(safeToggle).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await app.close();
    }
  }));

test('切换成品版本、系列风格模板、采用与原生导出成品封面', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const coverAsset = fixture.db.put(
      'asset',
      randomUUID(),
      {
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'frame',
        name: 'C · 封面',
        description: '',
        prompt: '',
      },
      0,
      fixture.project.id,
    ).data;
    const first = await fixture.assets.addVersion(coverAsset.id, FOREST);
    const second = await fixture.assets.addVersion(coverAsset.id, FOREST);
    const covers = coverService(fixture);
    const cover = covers.get({ videoId: fixture.video.id });
    const stored = fixture.db.require<Video>('video', fixture.video.id);
    fixture.db.put(
      'video',
      stored.id,
      {
        ...stored,
        cover: { ...cover, assetId: coverAsset.id, backgroundVersionId: first.id },
      },
      stored.revision,
    );

    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      const strip = page.getByRole('group', { name: '生成的封面' });
      await expect(strip.getByRole('button', { name: /^使用封面 / })).toHaveCount(2);
      await strip.getByRole('button', { name: '使用封面 2' }).click();
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.backgroundVersionId)
        .toBe(second.id);

      await page.getByRole('button', { name: '系列风格' }).click();
      await page.getByLabel('简介要求').fill('频道名 Grace Daily English');
      await page.getByRole('button', { name: '保存模板' }).click();
      await expect(page.getByRole('button', { name: '保存模板' })).toBeHidden();
      await expect
        .poll(
          () =>
            fixture.projects.workspace(fixture.video.id).project.coverTemplate?.descriptionGuide,
        )
        .toBe('频道名 Grace Daily English');

      await page.getByRole('button', { name: '采用为封面', exact: true }).click();
      await expect(page.getByText('已采用 YouTube 封面', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '已设为封面', exact: true })).toBeDisabled();
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.adoptedFileId)
        .toBe(second.fileId);

      // 删除未采用的封面 1，只保留已采用的封面 2；再验证导出与删除已采用封面时前端状态立即清空。
      await strip.getByRole('button', { name: '删除历史封面 1', exact: true }).click();
      const deleteConfirm = page.getByRole('alertdialog', { name: '删除历史封面' });
      await deleteConfirm.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByText('已删除历史封面。', { exact: true })).toBeVisible();
      await expect(strip.getByRole('button', { name: /^使用封面 / })).toHaveCount(1);

      const exportTarget = join(fixture.root, 'exported-cover.png');
      await queueSaveDialog(app, { path: exportTarget });
      await page.getByRole('button', { name: '导出封面' }).click();
      await expect(page.getByText('已导出 YouTube 封面。', { exact: true })).toBeVisible();
      expect(existsSync(exportTarget)).toBe(true);
      expect(readFileSync(exportTarget).equals(readFileSync(FOREST))).toBe(true);

      // 删除最后一张已采用封面：按钮立即回到未采用态（置灰「采用为封面」），不残留旧 adoptedFileId。
      await strip.getByRole('button', { name: '删除历史封面 1', exact: true }).click();
      const deleteAdoptedConfirm = page.getByRole('alertdialog', { name: '删除已采用的封面' });
      await deleteAdoptedConfirm.getByRole('button', { name: '删除', exact: true }).click();
      await expect(page.getByRole('button', { name: '采用为封面', exact: true })).toBeDisabled();
      await expect(strip).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));

test('标题与简介：YouTube 多语言翻译视图与复制', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const old = fixture.db.require<Video>('video', fixture.video.id);
    const service = coverService(fixture);
    fixture.db.put(
      'video',
      old.id,
      {
        ...old,
        cover: {
          ...service.get({ videoId: old.id }),
          publishTexts: { en: { title: 'Leo Hates Veggies?!', description: 'What happens?' } },
        },
      },
      old.revision,
    );
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      await page.getByRole('button', { name: '多语言翻译' }).click();
      const saved = () => fixture.db.require<Video>('video', fixture.video.id).cover;
      const languages = page.getByRole('group', { name: '简介语言' });
      const more = page.getByRole('combobox', { name: '翻译成其他语言' });

      await expect(languages.getByRole('button')).toHaveText(['简体中文', '英语']);
      await expect(more).toBeDisabled();

      await page.getByLabel('发布标题（简体中文）').fill('Leo 不爱吃蔬菜？！');
      await page.getByLabel('视频简介（简体中文）').fill('Leo 不肯吃蔬菜……');
      await expect.poll(() => saved()?.publishTexts?.['zh-Hans']?.title).toBe('Leo 不爱吃蔬菜？！');
      await expect(more).toBeEnabled();

      await languages.getByRole('button', { name: '英语' }).click();
      await expect(page.getByLabel('视频简介（英语）')).toHaveValue('What happens?');
      const clipboardText = async () =>
        String(await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, '\n');
      await page.getByRole('button', { name: '复制简介（英语）' }).click();
      await expect(page.getByText('已复制英语简介')).toBeVisible();
      await expect.poll(clipboardText).toBe('What happens?');
    } finally {
      await app.close();
    }
  }));

test('5 平台切换、实时字数校验、平台独立成品微调栏与满屏不滚动布局', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const service = coverService(fixture);
    const initial = fixture.db.require<Video>('video', fixture.video.id);
    await service.importBackground({
      videoId: fixture.video.id,
      expectedRevision: initial.revision,
      platform: 'wechat',
      aspectRatio: '3:4',
      path: FOREST,
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);

      await page.setViewportSize({ width: 1500, height: 900 });
      await expect
        .poll(() =>
          page.evaluate(() => {
            const main = document.querySelector('.main-workspace')!;
            const sidebar = document.querySelector('.cover-sidebar')!.getBoundingClientRect();
            const publish = document.querySelector('.cover-publish')!.getBoundingClientRect();
            return {
              scrolls: main.scrollHeight > main.clientHeight + 1,
              aligned: Math.abs(sidebar.bottom - publish.bottom) <= 2,
            };
          }),
        )
        .toEqual({ scrolls: false, aligned: true });

      await page.getByRole('tab', { name: '视频号' }).click();
      await page.getByRole('button', { name: 'AI 设计', exact: true }).click();
      const wechatDialog = page.getByRole('dialog', { name: 'AI 设计封面 · 视频号 (3:4)' });
      await expect(wechatDialog.getByRole('button', { name: /电影海报/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page
        .getByRole('button', { name: '关闭AI 设计封面 · 视频号 (3:4)', exact: true })
        .click();
      const shortTitle = page.getByLabel('短标题', { exact: true });
      await shortTitle.fill('太短');
      await expect(page.getByLabel('标题字数')).toContainText('建议不少于 6 字');
      await shortTitle.fill('这条视频号短标题明显超过了十六个字上限');
      await expect(page.getByLabel('标题字数')).toContainText('超出上限');
      await shortTitle.fill('周末集市开张啦！');
      await page.getByLabel('视频描述', { exact: true }).fill('小摊刚开张！\n#你好奇遇 #英语启蒙');

      expect(
        fixture.db.require<Video>('video', fixture.video.id).cover?.platforms?.wechat
          ?.backgroundVersionId,
      ).toBeTruthy();
      expect(
        fixture.db.require<Video>('video', fixture.video.id).cover?.backgroundVersionId,
      ).toBeUndefined();
      await expect(page.getByLabel('微调重绘要求')).toBeVisible();

      await page.getByRole('tab', { name: '小红书' }).click();
      await expect(page.getByRole('button', { name: '采用为封面', exact: true })).toBeDisabled();
      await expect(page.getByRole('textbox', { name: '封面生图提示词' })).toHaveText('');
      await expect(page.getByLabel('微调重绘要求')).toHaveCount(0);
      await page
        .getByLabel('笔记标题', { exact: true })
        .fill('这是一条超过二十字上限的小红书笔记标题测试文本');
      await expect(page.getByLabel('标题字数')).toContainText('超出上限');

      await page.getByRole('tab', { name: '抖音' }).click();
      await page.getByRole('button', { name: 'AI 设计', exact: true }).click();
      const douyinDialog = page.getByRole('dialog', { name: 'AI 设计封面 · 抖音 (3:4)' });
      await expect(douyinDialog.getByRole('button', { name: /悬念故事/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page.getByRole('button', { name: '关闭AI 设计封面 · 抖音 (3:4)', exact: true }).click();
      await page
        .getByRole('group', { name: '画幅比例' })
        .getByRole('button', { name: '9:16' })
        .click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const frame = document.querySelector('.cover-preview-frame')!.getBoundingClientRect();
            return Math.round((frame.width / frame.height) * 100);
          }),
        )
        .toBe(56);

      await page.getByRole('tab', { name: 'B 站' }).click();
      await page
        .getByRole('group', { name: '画幅比例' })
        .getByRole('button', { name: '4:3' })
        .click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const frame = document.querySelector('.cover-preview-frame')!.getBoundingClientRect();
            return Math.round((frame.width / frame.height) * 100);
          }),
        )
        .toBe(133);
    } finally {
      await app.close();
    }
  }));
