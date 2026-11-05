/**
 * 分镜与生成里的参考素材：点缩略图打开大图预览，关闭后回到原处；移除按钮仍是单独的按钮。
 * 本段简述和镜头文字里的素材标签，双击也打开同一张大图；右键卡片可以复制图片、设置参考方式（H3 保留等级）。
 */
import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { AuthoringService } from '../../src/features/authoring/service';

test('点分镜段参考素材的缩略图查看大图', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    const old = fixture.projects.workspace(fixture.video.id).video;
    fixture.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const asset = fixture.assets.create({
      projectId: fixture.project.id,
      name: '森林',
      type: 'scene',
      description: '树林',
    });
    const version = await fixture.assets.addVersion(
      asset.id,
      resolve('tests/fixtures/visuals/forest.png'),
    );
    new AuthoringService(fixture.db, fixture.projects, {} as never, {} as never).save({
      videoId: fixture.video.id,
      stage: 'storyboard',
      content: [
        {
          title: '树林',
          description: `女孩走进@[森林](${version.id})`,
          seconds: 5,
          shots: [{ start: 0, end: 5, text: `镜头推进@[森林](${version.id})深处` }],
          assetNames: ['森林'],
          referenceVersionIds: [version.id],
        },
      ],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      const strip = page.getByRole('list', { name: '参考素材顺序', exact: true });
      await expect(
        strip.getByRole('button', { name: '移除参考素材 森林', exact: true }),
      ).toBeVisible();
      await strip.getByRole('button', { name: '查看大图 森林', exact: true }).click();
      const preview = page.getByRole('dialog', { name: '素材预览：森林', exact: true });
      await expect(preview).toBeVisible();
      await expect(preview.locator('img')).toHaveAttribute(
        'src',
        `studio-media://media/${version.fileId}`,
      );
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await expect(strip.getByRole('button', { name: '查看大图 森林', exact: true })).toBeVisible();

      for (const editorName of ['本段简述', '镜头 1 画面']) {
        const mention = page
          .getByRole('textbox', { name: editorName, exact: true })
          .locator('[data-type="mention"]', { hasText: '森林' });
        await mention.dblclick();
        await expect(preview).toBeVisible();
        await expect(preview.locator('img')).toHaveAttribute(
          'src',
          `studio-media://media/${version.fileId}`,
        );
        await page.keyboard.press('Escape');
        await expect(preview).toHaveCount(0);
      }

      // 右键卡片：复制图片，和“参考方式”二级菜单。
      const card = strip.getByRole('listitem').filter({ hasText: '森林' });
      const menu = page.getByRole('menu', { name: '参考素材：森林', exact: true });
      const levels = page.getByRole('menu', { name: '参考方式', exact: true });
      const badge = strip.getByLabel('参考方式 森林：弱参考', { exact: true });
      await card.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '复制图片', exact: true }).click();
      await expect(page.getByText('已复制图片。')).toBeVisible();
      // 在主进程里读剪贴板（这个 Electron 版本的剪贴板是异步的 read/write 接口）；
      // Playwright 的类型把参数当作浏览器对象，这里按实际形状声明。
      const types = await app.evaluate(async (electron) => {
        const { clipboard } = electron as unknown as {
          clipboard: { read(): Promise<{ types: readonly string[] }[]> };
        };
        return (await clipboard.read()).flatMap((item) => [...item.types]);
      });
      expect(types).toContain('image/png');

      // 参考方式：默认完整保留，卡片上不标；选弱参考后缩略图上标出，悬停看保留说明。
      await expect(badge).toHaveCount(0);
      await card.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '参考方式', exact: true }).hover();
      await expect(levels.getByRole('menuitemradio', { name: '完整保留' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await levels.getByRole('menuitemradio', { name: '弱参考' }).click();
      await expect(menu).toHaveCount(0);
      await expect(badge).toBeVisible();
      await expect(badge).toHaveAttribute('title', /只参考环境的地貌、色调和氛围/);
      // 编辑保留说明：打开设置窗口，停在弱参考；改回完整保留后记录删除，标记消失。
      await card.click({ button: 'right' });
      await menu.getByRole('menuitem', { name: '参考方式', exact: true }).hover();
      await expect(levels).toBeVisible();
      await page.screenshot({
        path: 'docs/verification/screenshots/reference-retention.png',
        clip: await strip.boundingBox().then((box) => ({
          x: box!.x,
          y: box!.y,
          width: 520,
          height: 200,
        })),
      });
      await levels.getByRole('menuitem', { name: '编辑保留说明…', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '参考方式：森林', exact: true });
      await expect(dialog.getByRole('radio', { name: '弱参考', exact: true })).toBeChecked();
      await expect(dialog.getByRole('textbox', { name: '保留说明', exact: true })).toHaveValue(
        '只参考环境的地貌、色调和氛围，不沿用参考图的机位、构图和景别。',
      );
      await dialog.getByRole('radio', { name: '完整保留', exact: true }).check();
      await dialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(badge).toHaveCount(0);
    } finally {
      await app.close();
    }
  }));
