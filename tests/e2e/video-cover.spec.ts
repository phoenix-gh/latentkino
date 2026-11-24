/**
 * 封面页：画面标签改标题与强调词、系列模板、采用；发布标签的多语言简介；
 * 自动保存遇到版本冲突重试、字体损坏不能导出；旧封面打开后位置不变。
 */
import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { elementCenter } from './helpers/cover-stage';
import { CoverService } from '../../src/features/cover/service';
import type { Video } from '../../src/shared/domain';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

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
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__coverStage?.findOne('#headline')))
    .toBe(true);
}

test('底图提示词按版式保存，首次切换为空，切回、撤销和重新打开均恢复对应内容', async () =>
  withContinuousFixture(async (fixture) => {
    storyboardMode(fixture);
    const covers = coverService(fixture);
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      cover: {
        ...covers.get({ videoId: fixture.video.id }),
        layout: 'bottom',
        scene: '底部版式的画面描述',
        scenesByLayout: { right: '右侧版式已有的画面描述' },
      },
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      await page.getByRole('tab', { name: '画面', exact: true }).click();
      const scene = page.getByLabel('画面描述', { exact: true });
      await expect(scene).toHaveValue('底部版式的画面描述');
      await page.getByRole('button', { name: '左侧竖排', exact: true }).click();
      await expect(scene).toHaveValue('');
      await expect(page.getByRole('button', { name: '生成画面', exact: true })).toBeDisabled();
      await scene.fill('左侧版式的画面描述');
      await page.getByRole('button', { name: '底部横排', exact: true }).click();
      await expect(scene).toHaveValue('底部版式的画面描述');
      await page.getByRole('button', { name: '右侧竖排', exact: true }).click();
      await expect(scene).toHaveValue('右侧版式已有的画面描述');
      await page.getByRole('button', { name: '左侧竖排', exact: true }).click();
      await expect(scene).toHaveValue('左侧版式的画面描述');
      await page.getByRole('button', { name: '撤销封面修改', exact: true }).click();
      await expect(scene).toHaveValue('右侧版式已有的画面描述');
      await page.getByRole('button', { name: '重做封面修改', exact: true }).click();
      await expect(scene).toHaveValue('左侧版式的画面描述');
      await expect
        .poll(
          () => fixture.db.require<Video>('video', fixture.video.id).cover?.scenesByLayout?.left,
        )
        .toBe('左侧版式的画面描述');
      // 左侧描述可能在撤销前就已保存，还要等待重做后的当前版式写入再刷新。
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.layout)
        .toBe('left');
      await page.reload();
      await openCover(page);
      await page.getByRole('tab', { name: '画面', exact: true }).click();
      await expect(scene).toHaveValue('左侧版式的画面描述');
      await page.getByRole('button', { name: '底部横排', exact: true }).click();
      await expect(scene).toHaveValue('底部版式的画面描述');
    } finally {
      await app.close();
    }
  }));

test('封面页编辑标题与模板并采用封面', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    // 预先放一张底图：建好封面素材并加一个版本，省去真实出图。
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
    const version = await fixture.assets.addVersion(
      coverAsset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const second = await fixture.assets.addVersion(
      coverAsset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const covers = coverService(fixture);
    const cover = covers.get({ videoId: fixture.video.id });
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      cover: {
        ...cover,
        assetId: coverAsset.id,
        backgroundVersionId: version.id,
        headlines: [{ text: 'RUN LEO RUN!', emphasis: [] }],
      },
    });
    // 封面素材和底图由后台管理，save 不接收界面传来的值，直接写进库里。
    const stored = fixture.db.require<Video>('video', fixture.video.id);
    fixture.db.put(
      'video',
      stored.id,
      {
        ...stored,
        cover: { ...stored.cover!, assetId: coverAsset.id, backgroundVersionId: version.id },
      },
      stored.revision,
    );

    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      // 多次生成的底图在右侧（没选中元素时）选择，左侧画面标签里不再列出。
      await expect(page.getByRole('group', { name: '生成的画面' })).toHaveCount(1);
      const backgrounds = page
        .getByRole('complementary', { name: '属性' })
        .getByRole('group', { name: '生成的画面' });
      await expect(backgrounds.getByRole('button')).toHaveCount(2);
      await backgrounds.getByRole('button', { name: '使用画面 2' }).click();
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.backgroundVersionId)
        .toBe(second.id);
      // 画面标签里不再有标题输入；标题在画布上选中后到属性里改，备选也在那里。
      await page.getByRole('tab', { name: '画面' }).click();
      await expect(page.getByLabel('本集标题')).toHaveCount(0);
      const center = await elementCenter(page, 'headline');
      await page.mouse.click(center.x, center.y);
      await page.getByRole('button', { name: 'RUN LEO RUN!' }).click();
      await expect(page.getByLabel('内容', { exact: true })).toHaveValue('RUN LEO RUN!');
      await page.getByLabel('内容', { exact: true }).fill('LEO NEEDS OUT NOW!');
      const word = page.getByRole('button', { name: 'NOW!', exact: true });
      await word.click();
      await expect(word).toHaveAttribute('aria-pressed', 'true');

      await page.getByRole('button', { name: '系列模板' }).click();
      await page.getByLabel('简介要求').fill('频道名 Grace Daily English');
      await page.getByRole('button', { name: '保存模板' }).click();
      await expect(page.getByRole('button', { name: '保存模板' })).toBeHidden();
      await expect
        .poll(
          () =>
            fixture.projects.workspace(fixture.video.id).project.coverTemplate?.descriptionGuide,
        )
        .toBe('频道名 Grace Daily English');

      await page.getByRole('button', { name: '采用封面' }).click();
      await expect(page.getByText('已采用封面')).toBeVisible();
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.adoptedFileId)
        .toBeTruthy();
      expect(fixture.db.require<Video>('video', fixture.video.id).cover?.headline).toEqual({
        text: 'LEO NEEDS OUT NOW!',
        emphasis: [3],
      });
    } finally {
      await app.close();
    }
  }));

test('标题与简介：主语言简体中文，已有内容的语言才显示，其他语言从“更多语言”翻译', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    // 旧数据里已有英语内容：英语也显示出来。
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
      const saved = () => fixture.db.require<Video>('video', fixture.video.id).cover;
      const languages = page.getByRole('group', { name: '简介语言' });
      const more = page.getByRole('combobox', { name: '翻译成其他语言' });

      // 只显示主语言和已有内容的语言，默认显示主语言。
      await expect(languages.getByRole('button')).toHaveText(['简体中文', '英语']);
      await expect(languages.getByRole('button', { name: '简体中文' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByRole('button', { name: '生成简体中文标题和简介' })).toBeVisible();
      // 主语言还没写好，不能翻译。
      await expect(more).toBeDisabled();

      await page.getByLabel('发布标题（简体中文）').fill('Leo 不爱吃蔬菜？！');
      await page.getByLabel('视频简介（简体中文）').fill('Leo 不肯吃蔬菜……');
      await expect(page.getByRole('button', { name: '重新生成简体中文标题和简介' })).toBeVisible();
      await expect.poll(() => saved()?.publishTexts?.['zh-Hans']?.title).toBe('Leo 不爱吃蔬菜？！');
      // 更多语言里只列还没显示的语言。
      await expect(more).toBeEnabled();
      await expect(more.locator('option', { hasText: '日语' })).toHaveCount(1);
      await expect(more.locator('option', { hasText: '英语' })).toHaveCount(0);

      // 切到英语：从简体中文重新翻译，内容还在，可复制。
      await languages.getByRole('button', { name: '英语' }).click();
      await expect(page.getByLabel('发布标题（简体中文）')).toHaveCount(0);
      await expect(page.getByLabel('视频简介（英语）')).toHaveValue('What happens?');
      await expect(page.getByRole('button', { name: '从简体中文重新翻译英语' })).toBeVisible();
      const clipboardText = async () =>
        String(await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, '\n');
      await page.getByRole('button', { name: '复制简介（英语）' }).click();
      await expect(page.getByText('已复制英语简介')).toBeVisible();
      await expect.poll(clipboardText).toBe('What happens?');
    } finally {
      await app.close();
    }
  }));

test('出场角色从本集角色里点选，视频在别处改动后仍能保存，字体损坏时不能导出', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    for (const name of ['Leo', 'Maya'])
      fixture.assets.create({
        projectId: fixture.project.id,
        videoId: fixture.video.id,
        type: 'character',
        name,
        brief: name,
      });
    // 旧版模板的本集标题样式指向一个不是字体的文件：迁移后本集标题用它，渲染前加载会失败。
    const brokenFont = await fixture.assets.media.importFile(
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const covers = coverService(fixture);
    const template = covers.getTemplate({ projectId: fixture.project.id });
    covers.saveTemplate({
      projectId: fixture.project.id,
      expectedRevision: fixture.projects.workspace(fixture.video.id).project.revision,
      template: {
        ...template,
        headlineStyle: {
          ...template.headlineStyle!,
          font: 'BrokenFont',
          fontFileId: brokenFont.id,
        },
      },
    });

    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      await page.getByRole('tab', { name: '画面' }).click();

      const characters = page.getByRole('group', { name: '出场角色' });
      await characters.getByRole('button', { name: 'Leo' }).click();
      await characters.getByRole('button', { name: 'Maya' }).click();
      await expect(characters.getByRole('button', { name: 'Maya' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      // 应用不知道的一次视频改动：之后的自动保存会遇到版本冲突，应取最新版本重试成功。
      const current = fixture.db.require<Video>('video', fixture.video.id);
      fixture.db.put('video', current.id, { ...current, brief: '别处改了简介' }, current.revision);
      await page.getByLabel('画面描述').fill('Leo 和 Maya 在走廊里尖叫');
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.scene)
        .toBe('Leo 和 Maya 在走廊里尖叫');
      expect(fixture.db.require<Video>('video', fixture.video.id).cover?.characterNames).toEqual([
        'Leo',
        'Maya',
      ]);
      expect(fixture.db.require<Video>('video', fixture.video.id).brief).toBe('别处改了简介');

      await page.getByRole('button', { name: '导出', exact: true }).click();
      await page.getByRole('menuitem', { name: /导出 16:9/ }).click();
      await expect(page.getByText(/字体“BrokenFont”加载失败/).first()).toBeVisible();
    } finally {
      await app.close();
    }
  }));

test('旧封面打开后位置不变', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(90000);
    storyboardMode(fixture);
    const covers = coverService(fixture);
    const cover = covers.get({ videoId: fixture.video.id });
    covers.save({
      videoId: fixture.video.id,
      expectedRevision: fixture.db.require<Video>('video', fixture.video.id).revision,
      cover: {
        ...cover,
        layout: 'bottom',
        headline: { text: 'WHAT HAPPENED TO THE CAKE?', emphasis: [1] },
        headlineNudge: { x: 0.02, y: 0, scale: 1 },
        elementTransforms: { brand: { x: 0, y: 0, rotation: -8, scaleX: 1, scaleY: 1 } },
      },
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await openCover(page);
      const node = (id: string) =>
        page.evaluate((elementId) => {
          const found = (window as any).__coverStage.findOne(`#${elementId}`);
          return { x: found.x(), rotation: found.rotation() };
        }, id);
      // 底部横排的本集标题居中于文字区：中心 x = 0.04×1920 + 0.76×1920/2，再加旧微调 0.02×1920。
      expect(Math.abs((await node('headline')).x - (76.8 + 729.6 + 38.4))).toBeLessThanOrEqual(1);
      expect((await node('brand')).rotation).toBe(-8);
      // 迁移结果写回数据库。
      await expect
        .poll(() => fixture.db.require<Video>('video', fixture.video.id).cover?.elements?.length)
        .toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  }));
