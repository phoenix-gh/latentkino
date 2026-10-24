import { test, expect } from '@playwright/test';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { applyContinuousPlan } from '../../src/features/continuous/planning';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { continuousServer } from './helpers/continuous-server';
import { resolve } from 'node:path';
test('second segment prepares its image from previous result inside the source area then submits I2VA', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(60000);
    applyContinuousPlan(f.db, f.projects, f.projects.workspace(f.video.id), [
      { title: '树林', description: '穿过树林', seconds: 1 },
      { title: '溪边', description: '抵达溪边', seconds: 1 },
    ]);
    const clip = await createFrameFixture({ directory: f.root, kind: 'cfr', audio: false }),
      first = f.projects.workspace(f.video.id).segments[0];
    await seedResult(f, first.id, clip);
    const server = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
      settings = new SettingsService(f.db, resolve(f.root, 'media'), {
        get: () => '',
        set: () => {},
      });
    settings.saveProvider({
      name: 'mock',
      baseUrl: server.url + '/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
    });
    const service = settings.saveComfyService({
        name: 'mock',
        baseUrl: server.url,
        headers: [],
        enabled: true,
      }),
      wf = new WorkflowService(f.db).save({
        name: '连续生成',
        serviceId: service.id,
        outputType: 'video',
        modes: ['T2VA', 'I2VA'],
        promptProfileId: 'h3',
        template: { '1': { class_type: 'SaveVideo', inputs: { prompt: '', mode: '', image: '' } } },
        mappings: [
          { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
          { source: 'generationMode', nodeId: '1', input: 'mode', required: true },
          { source: 'firstFrame', nodeId: '1', input: 'image', required: true },
        ],
        outputNodes: ['1'],
        maxSeconds: 10,
        maxReferences: 1,
      });
    f.projects.save({ ...f.project, videoWorkflowId: wf.id });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '视频生成', exact: true }).click();
      await page.locator('[data-testid=segment-cards] .segment-select').nth(1).click();
      const source = page.getByRole('region', { name: '本段起始画面', exact: true });
      await expect(source).toBeVisible();
      await expect(
        page.getByRole('button', { name: '编写本段提示词', exact: true }),
      ).toBeDisabled();
      await page.getByLabel('本段画面与运动描述').fill('保留本段新编辑，继续向溪边运动');
      await source.getByRole('button', { name: '采用上一段结果并使用尾帧', exact: true }).click();
      await expect(source.getByText('接续帧已就绪', { exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await source.getByRole('button', { name: '重新选择接续帧', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '选择接续点', exact: true })).toBeVisible();
      const slider = page.getByRole('slider', { name: '接续帧位置' });
      await slider.fill('11');
      await page.getByRole('button', { name: '准备下一段', exact: true }).click();
      await expect(source.getByText('接续帧已就绪', { exact: true })).toBeVisible();
      await expect(page.locator('.continuous-generation-controls img')).toHaveCount(1);
      await expect(source.getByText('上一段第 12 帧 · 0.458 秒', { exact: true })).toBeVisible();
      await expect(
        source.getByRole('button', { name: '重新选择接续帧', exact: true }),
      ).toBeEnabled();
      for (const width of [1672, 1280]) {
        await page.setViewportSize({ width, height: 1000 });
        await source.scrollIntoViewIfNeeded();
        await expect(source).toBeVisible();
        expect((await source.boundingBox())!.height).toBeLessThan(230);
        expect(await source.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await source.screenshot({
          path: 'docs/verification/screenshots/source-card-' + width + '.png',
        });
      }
      await page.evaluate(() => document.documentElement.classList.add('dark'));
      await source.screenshot({ path: 'docs/verification/screenshots/source-card-dark.png' });
      await page.evaluate(() => document.documentElement.classList.remove('dark'));
      await expect(page.getByRole('button', { name: '编辑翻译模板', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '放弃本次续接草稿', exact: true })).toHaveCount(
        0,
      );
      await expect(page.getByRole('button', { name: '翻译为英文', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '翻译为中文', exact: true })).toBeVisible();
      await expect(page.getByLabel('本段画面与运动描述')).toHaveValue(
        '保留本段新编辑，继续向溪边运动',
      );
      const s = await page.evaluate(async (id) => {
        const r = await window.studio.videos.get({ videoId: id });
        if (!r.ok) throw Error(r.error.message);
        return r.value.segments[1];
      }, f.video.id);
      expect(s.references[0].assetVersionId).toBe(s.continuationSource!.assetVersionId);
      expect(s.continuationSource!.point.index).toBe(11);
      await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
      await expect(page.getByLabel('最终提示词 · English')).toHaveValue(/Continue moving/);
      await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
      await expect.poll(() => server.uploads).toBe(1);
      await expect.poll(() => server.submissions.length).toBe(1);
      expect(server.submissions[0].inputs.mode).toBe('I2VA');
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
      await server.close();
    }
  }));
