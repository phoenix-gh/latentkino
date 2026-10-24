import { test, expect } from '@playwright/test';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { PromptPresetService } from '../../src/features/prompts/preset-service';
import { ContinuousService } from '../../src/features/continuous/service';
import { FrameService } from '../../src/features/media/frame-service';
import { launchDesktop } from './helpers/desktop';
test('continuous workbench and template dialog remain usable at desktop and smaller window sizes', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(90000);
    const service = f.db.put('comfy_service', 'layout-service', {
        name: '本地工作流',
        baseUrl: 'http://127.0.0.1:1',
        enabled: true,
        headers: [],
      }).data,
      wf = f.db.put('workflow', 'layout-workflow', {
        name: '持续镜头 · 通用视频',
        serviceId: service.id,
        outputType: 'video',
        modes: ['T2VA'],
        promptProfileId: 'generic-video',
        enabled: true,
        template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '' } } },
        mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt' }],
        outputNodes: ['1'],
        maxSeconds: 10,
        minSeconds: 1,
        durationOptions: [],
        maxReferences: 0,
      }).data;
    f.projects.save({ ...f.project, videoWorkflowId: wf.id });
    new PromptPresetService(f.db).initializeVideo(f.video.id);
    new ContinuousService(f.db, f.projects, new FrameService(f.db, f.assets)).saveBrief({
      videoId: f.video.id,
      expectedRevision: f.video.revision,
      brief: '清晨森林小路，镜头缓慢向前，薄雾流动。',
      settings: {
        firstMode: 'T2VA',
        motionIntent: '保持平稳速度沿小路向前，阳光穿过树冠，不停顿。',
      },
    });
    const before = f.projects.workspace(f.video.id);
    f.db.put(
      'video',
      before.video.id,
      {
        ...before.video,
        continuous: {
          ...before.video.continuous!,
          planSource: before.video.continuous!.motionIntent,
        },
      },
      before.video.revision,
    );
    const segment = before.segments[0];
    f.projects.saveSegment({
      ...segment,
      continuousPlanned: true,
      prompts: {
        zh: '镜头沿林间小路持续向前，薄雾缓慢流动。',
        en: 'Move steadily forward along the forest path, with slowly drifting morning mist.',
        submitLanguage: 'en',
        syncState: 'synced',
      },
    });
    const planned = f.projects.workspace(f.video.id).segments[0];
    f.db.put('segment', planned.id, { ...planned, continuousPlanned: true }, planned.revision);
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await expect(page.getByRole('heading', { name: '创意开发', exact: true })).toBeVisible();
      await page.screenshot({ path: 'docs/verification/screenshots/creative-development.png' });
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      await page.getByLabel('画幅比例').selectOption('9:16');
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await expect(page.getByRole('button', { name: '编辑拆分模板', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '保存视频设置', exact: true }).click();
      await page
        .getByRole('dialog', { name: '视频设置', exact: true })
        .getByRole('button', { name: '取消', exact: true })
        .click();
      await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
      const spec = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value.video.spec;
      }, f.video.id);
      expect(spec).toMatchObject({ width: 90, height: 160, aspectRatio: '9:16' });
      for (const width of [1672, 1280]) {
        await page.setViewportSize({ width, height: width === 1672 ? 1000 : 800 });
        await expect(page.getByLabel('本次视频工作流')).toHaveCount(0);
        await expect(
          page.locator('.top-actions').getByRole('button', { name: '生成完整预览', exact: true }),
        ).toBeVisible();
        await expect(page.getByRole('button', { name: '进入成片导出', exact: true })).toHaveCount(
          0,
        );
        await expect(page.getByRole('heading', { name: /首段视频|续接 \d/ })).toHaveCount(0);
        const gap = await page.evaluate(() => {
          const cards = document.querySelector('.segment-section')!.getBoundingClientRect(),
            editor = document.querySelector('.editor-columns')!.getBoundingClientRect();
          return editor.top - cards.bottom;
        });
        expect(gap).toBeLessThanOrEqual(16);
        const header = page.locator('.workbench-heading');
        const before = (await header.boundingBox())!;
        await page.locator('.main-workspace').evaluate((el) => (el.scrollTop = 400));
        await expect
          .poll(() => header.evaluate((el) => el.getBoundingClientRect().top))
          .toBeCloseTo(before.y, 0);
        if (width === 1280)
          expect(
            await page.locator('.main-workspace').evaluate((el) => el.scrollTop),
          ).toBeGreaterThan(0);
        await page.locator('.main-workspace').evaluate((el) => (el.scrollTop = 0));
        await page.getByRole('button', { name: '视频设置', exact: true }).click();
        const options = page.getByRole('dialog', { name: '视频设置', exact: true });
        await options.getByRole('tab', { name: '生成设置', exact: true }).click();
        await expect(options.getByLabel('视频生成工作流', { exact: true })).toHaveValue('');
        await expect(options.getByText(/生效工作流：持续镜头/)).toBeVisible();
        await options.getByRole('button', { name: '取消', exact: true }).click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: `docs/verification/screenshots/continuous-generation-${width}.png`,
        });
      }
      await expect(page.getByRole('button', { name: '编辑本环节模板', exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByRole('button', { name: '编辑拆分模板', exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: '视频设置', exact: true }).click();
      await expect(
        page
          .getByRole('dialog', { name: '视频设置', exact: true })
          .getByRole('button', { name: '编辑拆分模板', exact: true }),
      ).toHaveCount(0);
      await page.getByRole('tab', { name: '提示词模板', exact: true }).click();
      await page.getByRole('button', { name: '编辑本环节模板', exact: true }).click();
      await expect(page.getByLabel('系统提示词模板')).toBeVisible();
      await page.screenshot({ path: 'docs/verification/screenshots/continuous-template-1280.png' });
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
    }
  }));
