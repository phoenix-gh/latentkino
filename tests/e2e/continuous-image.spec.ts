import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchDesktop } from './helpers/desktop';
import { continuousServer } from './helpers/continuous-server';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('optional generated or imported start image feeds I2VA without making image workflow mandatory', async () => {
  test.setTimeout(90000);
  const root = mkdtempSync(join(tmpdir(), 'mk-cont-image-')),
    clip = join(root, 'clip.mp4'),
    image = resolve('tests/fixtures/visuals/forest.png');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=160x90:r=24:d=1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  const server = await continuousServer(clip, image),
    app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.evaluate(async (url) => {
      const api = window.studio,
        ok = (r: any) => {
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        };
      ok(
        await api.settings.saveProvider({
          name: '模拟',
          baseUrl: url + '/v1',
          headers: [],
          enabled: true,
          models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
        }),
      );
      const service = ok(
        await api.settings.saveComfyService({
          name: '模拟',
          baseUrl: url,
          headers: [],
          enabled: true,
        }),
      );
      const img = ok(
          await api.workflows.save({
            name: '图片',
            serviceId: service.id,
            outputType: 'image',
            promptProfileId: 'generic-image',
            template: { '1': { class_type: 'SaveImage', inputs: { prompt: '' } } },
            mappings: [{ source: 'prompt', nodeId: '1', input: 'prompt', required: true }],
            outputNodes: ['1'],
          }),
        ),
        video = ok(
          await api.workflows.save({
            name: '视频',
            serviceId: service.id,
            outputType: 'video',
            modes: ['I2VA'],
            promptProfileId: 'h3',
            template: {
              '1': { class_type: 'SaveVideo', inputs: { prompt: '', mode: '', image: '' } },
            },
            mappings: [
              { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
              { source: 'generationMode', nodeId: '1', input: 'mode', required: true },
              { source: 'firstFrame', nodeId: '1', input: 'image', required: true },
            ],
            outputNodes: ['1'],
            maxSeconds: 10,
            maxReferences: 1,
          }),
        ),
        p = ok(await api.projects.create({ name: '可选起始图' }));
      ok(
        await api.projects.save({
          ...p,
          imageWorkflowId: img.id,
          videoWorkflowId: video.id,
          defaultSpec: { aspectRatio: '16:9', width: 160, height: 90, fps: 24, targetSeconds: 1 },
        }),
      );
      ok(
        await api.videos.create({
          projectId: p.id,
          title: '生成起始图',
          brief: '森林小路',
          productionMode: 'continuous',
        }),
      );
    }, server.url);
    await page.reload();
    await page.locator('.creative-optional>summary').click();
    await page.getByLabel('使用起始图（可选）').check();
    await page.getByRole('button', { name: '编写起始图提示词', exact: true }).click();
    await expect(page.getByLabel('起始图最终提示词')).toHaveValue(/Continue moving/);
    await page.getByLabel('起始图最终提示词').fill('A forest path, still opening frame.');
    await page.getByRole('main').getByRole('button', { name: '生成起始图', exact: true }).click();
    await page.getByRole('button', { name: /采用这张图/ }).click({ timeout: 20000 });
    await page.getByRole('heading', { name: '完整内容', exact: true }).click();
    await page.getByLabel('完整视频内容与运镜').fill('森林小路，持续向前。');
    await page.getByRole('button', { name: '拆分段落', exact: true }).click();
    await expect(page.locator('.creative-segment-summary')).toHaveCount(3);
    await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
    await expect(page.locator('[data-testid=segment-cards] .segment-select')).toHaveCount(3);
    await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
    await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible({
      timeout: 20000,
    });
    expect(server.submissions[0].class_type).toBe('SaveImage');
    expect(server.submissions[0].inputs.prompt).toBe('A forest path, still opening frame.');
    expect(server.submissions[1].inputs.mode).toBe('I2VA');
    await page.evaluate(async () => {
      const api = window.studio,
        ok = (r: any) => {
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        },
        p = ok(await api.projects.list())[0];
      ok(await api.projects.save({ ...p, imageWorkflowId: undefined }));
      ok(
        await api.videos.create({
          projectId: p.id,
          title: '直接导入',
          brief: '森林缓慢前行',
          productionMode: 'continuous',
        }),
      );
    });
    await page.reload();
    await page.getByRole('button', { name: '直接导入', exact: true }).click();
    await expect(page.locator('.breadcrumb strong')).toHaveText('直接导入');
    await page.locator('.creative-optional>summary').click();
    await page.getByLabel('使用起始图（可选）').check();
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, image);
    await page.getByRole('button', { name: '导入起始图', exact: true }).click();
    await page.getByRole('heading', { name: '完整内容', exact: true }).click();
    await page.getByLabel('完整视频内容与运镜').fill('森林小路，持续向前。');
    await page.getByRole('button', { name: '拆分段落', exact: true }).click();
    await expect(page.locator('.creative-segment-summary')).toHaveCount(3);
    await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
    await expect(page.locator('[data-testid=segment-cards] .segment-select')).toHaveCount(3);
    await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
    await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible({
      timeout: 20000,
    });
    expect(server.submissions.filter((s) => s.class_type === 'SaveImage')).toHaveLength(1);
    expect(server.submissions[2].inputs.mode).toBe('I2VA');
  } finally {
    await app
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1;
      })
      .catch(() => {});
    await app.close();
    await server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
