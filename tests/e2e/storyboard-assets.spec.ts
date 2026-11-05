import { test, expect } from '@playwright/test';
import { withContinuousFixture, createFrameFixture } from '../helpers/continuous-fixture';
import { AuthoringService } from '../../src/features/authoring/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { launchDesktop } from './helpers/desktop';
import { resolve } from 'node:path';

test('script to episode reference, storyboard image and segment video are produced in one workbench', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(150000);
    const old = f.projects.workspace(f.video.id).video;
    f.db.put('video', old.id, { ...old, productionMode: 'storyboard' }, old.revision);
    const server = await continuousServer(
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      resolve('tests/fixtures/visuals/forest.png'),
    );
    const settings = new SettingsService(f.db, f.assets.media.root, {
      get: () => '',
      set: () => {},
    });
    settings.saveProvider({
      name: 'Mock',
      baseUrl: server.url + '/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
    });
    const comfy = settings.saveComfyService({
      name: 'Mock',
      baseUrl: server.url,
      headers: [],
      enabled: true,
    });
    const workflows = new WorkflowService(f.db),
      image = workflows.save({
        name: 'Image',
        serviceId: comfy.id,
        outputType: 'image',
        template: { '1': { class_type: 'SaveImage', inputs: { prompt: '', image: '' } } },
        mappings: [
          { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
          { source: 'firstFrame', nodeId: '1', input: 'image' },
        ],
        outputNodes: ['1'],
        maxReferences: 1,
      });
    const video = workflows.save({
      name: 'Video',
      serviceId: comfy.id,
      outputType: 'video',
      template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '', image: '' } } },
      mappings: [
        { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
        { source: 'firstFrame', nodeId: '1', input: 'image' },
      ],
      outputNodes: ['1'],
      modes: ['T2VA', 'I2VA'],
      maxSeconds: 5,
      maxReferences: 1,
    });
    f.projects.save({ ...f.project, imageWorkflowId: image.id, videoWorkflowId: video.id });
    new AuthoringService(f.db, f.projects, settings, {} as any).save({
      videoId: f.video.id,
      stage: 'script',
      content: '林间女孩推开木门，走进森林。',
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.getByRole('button', { name: '素材准备', exact: true }).click();
      await page.getByRole('button', { name: '从脚本提取', exact: true }).click();
      await expect(page.getByLabel('条目 1 名称')).toHaveValue('林间女孩');
      await page.getByRole('button', { name: '确认素材清单', exact: true }).click();
      await page.locator('.ea-card').filter({ hasText: '林间女孩' }).click();
      await page.getByLabel('画面描述', { exact: true }).fill('林间女孩，三视图角色设定');
      await page.getByRole('button', { name: '生成', exact: true }).click();
      await expect(page.getByRole('button', { name: '采纳', exact: true })).toBeVisible({
        timeout: 30000,
      });
      await page.getByRole('button', { name: '采纳', exact: true }).click();
      await page.getByRole('button', { name: '收起图片创作', exact: true }).click();
      await expect(page.locator('.ea-card').first()).toContainText('已采用');
      await page.getByRole('button', { name: '前往分镜', exact: true }).click();
      await page.getByRole('button', { name: '规划分镜', exact: true }).click();
      await expect
        .poll(async () => {
          const r = await page.evaluate(
            async (id) => window.studio.storyboard.get({ videoId: id }),
            f.video.id,
          );
          return r.ok ? r.value.shots.length : 0;
        })
        .toBe(2);
      const state = await page.evaluate(async (id) => {
        const r = await window.studio.storyboard.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(state.shots[0].referenceVersionIds).toHaveLength(1);
      // 分镜段保存后即同步出视频段落，不再需要“规划段落”。
      // 为 Shot 1 添加关键帧并设为首帧，在分镜图栏编写提示词并生成。
      const beats = page.getByRole('list', { name: '镜头列表', exact: true }).getByRole('listitem');
      await beats.nth(0).hover();
      await page.getByRole('button', { name: '为 Shot 1 添加关键帧', exact: true }).click();
      await beats.nth(0).locator('.shot-timeline-times').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '设为首帧', exact: true }).click();
      await page.getByRole('button', { name: '编写关键帧提示词', exact: true }).click();
      await expect(page.getByLabel('中文关键帧提示词', { exact: true })).not.toBeEmpty();
      await page.getByRole('button', { name: '生成关键帧', exact: true }).click();
      await expect.poll(() => server.uploads, { timeout: 30000 }).toBe(1);
      await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeEnabled({
        timeout: 30000,
      });
      await page.getByRole('button', { name: '采用此版本', exact: true }).click();
      await expect
        .poll(
          async () =>
            await page.evaluate(async (id) => {
              const r = await window.studio.storyboard.get({ videoId: id });
              if (!r.ok) throw Error(r.error.message);
              return r.value.shots[0].shots[0].keyframe?.adoptedVersionId;
            }, f.video.id),
        )
        .toBeTruthy();
      await page.getByRole('tab', { name: /视频/ }).click();
      await expect(page.getByLabel('最终提示词 · English')).toBeVisible();
      await page.getByLabel('分镜段名称', { exact: true }).fill('推开木门 · 编辑保留');
      await page.getByRole('button', { name: '编辑分镜 2：走进森林', exact: true }).click();
      await page
        .getByRole('button', { name: '编辑分镜 1：推开木门 · 编辑保留', exact: true })
        .click();
      await expect(page.getByLabel('分镜段名称', { exact: true })).toHaveValue(
        '推开木门 · 编辑保留',
      );
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
      // 采用首帧后自动判断为首帧生视频（工作流不支持参考生视频）；制作栏可收起，收起后分镜段内容仍可编辑。
      await expect(page.getByRole('radio', { name: '自动（首帧生视频）' })).toBeChecked();
      await page.getByRole('button', { name: '收起制作栏', exact: true }).click();
      await expect(page.getByLabel('分镜段名称', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '展开制作栏', exact: true }).click();
      // 在同一工作台写最终提示词、生成并采用本段视频。
      await page.getByLabel('最终提示词 · English').fill('The girl pushes the wooden door open.');
      await page.getByRole('button', { name: '生成本段', exact: true }).click();
      await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible({
        timeout: 30000,
      });
      await page.getByRole('button', { name: '采用此版本', exact: true }).click();
      await expect(page.getByRole('tab', { name: /视频.*已采用/ })).toBeVisible();
      for (const width of [1280, 1920]) {
        await page.setViewportSize({ width, height: 1080 });
        await page.locator('.main-workspace').evaluate((el) => (el.scrollTop = 0));
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({ path: `.cache/continuous-implementation/storyboard-${width}.png` });
      }
      await page.getByRole('button', { name: '外观设置' }).click();
      await page.getByRole('menuitemradio', { name: '深色', exact: true }).click();
      await page.screenshot({ path: '.cache/continuous-implementation/storyboard-dark.png' });
      const library = await page.evaluate(
        async (id) => window.studio.assets.list({ projectId: id }),
        f.project.id,
      );
      expect(library.ok && library.value.assets.length).toBe(0);
      const produced = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value;
      }, f.video.id);
      expect(produced.segments.map((s) => s.planSource?.boardShotId)).toEqual(
        state.shots.map((shot) => shot.id),
      );
      expect(produced.segments[0].generationMode).toBe('I2VA');
      expect(produced.segments[0].references[0].role).toBe('first_frame');
      expect(produced.segments[0].adoptedResultId).toBeTruthy();
      expect(produced.segments[1].generationMode).toBe('T2VA');
      await page.getByRole('button', { name: '进入成片剪辑', exact: true }).click();
      await expect(page.getByRole('heading', { name: '成片剪辑', exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      await server.close();
    }
  }));
