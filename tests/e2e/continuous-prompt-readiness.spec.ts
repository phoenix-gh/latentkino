import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchDesktop } from './helpers/desktop';
import { continuousServer } from './helpers/continuous-server';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('missing profile can be configured in place and development plans before generation', async () => {
  test.setTimeout(120000);
  const root = mkdtempSync(join(tmpdir(), 'mk-cont-e2e-')),
    clip = join(root, 'clip.mp4'),
    target = join(root, '完整长镜头.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=red:s=160x90:r=24:d=0.5',
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=160x90:r=24:d=0.5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=1',
    '-filter_complex',
    '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map',
    '[v]',
    '-map',
    '2:a:0',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  const server = await continuousServer(clip, resolve('tests/fixtures/visuals/forest.png')),
    app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1672, height: 1000 });
    await page.evaluate(async (url) => {
      const api = window.studio,
        ok = (r: any) => {
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        };
      ok(
        await api.settings.saveProvider({
          name: '本地测试',
          baseUrl: url + '/v1',
          apiKey: '',
          headers: [],
          enabled: true,
          models: [{ id: 'm', name: '测试', model: 'mock', timeoutMs: 10000 }],
        }),
      );
      const service = ok(
          await api.settings.saveComfyService({
            name: '本地模拟',
            baseUrl: url,
            headers: [],
            enabled: true,
          }),
        ),
        wf = ok(
          await api.workflows.save({
            name: '持续镜头测试',
            serviceId: service.id,
            outputType: 'video',
            modes: ['T2VA', 'I2VA'],
            template: {
              '1': { class_type: 'SaveVideo', inputs: { prompt: '', mode: '', image: '' } },
            },
            mappings: [
              { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
              { source: 'generationMode', nodeId: '1', input: 'mode', required: true },
              { source: 'firstFrame', nodeId: '1', input: 'image', required: false },
            ],
            outputNodes: ['1'],
            maxSeconds: 10,
            minSeconds: 1,
            durationOptions: [],
            maxReferences: 1,
          }),
        ),
        p = ok(await api.projects.create({ name: '持续镜头实测' }));
      ok(
        await api.projects.save({
          ...p,
          videoWorkflowId: wf.id,
          defaultSpec: { aspectRatio: '16:9', width: 160, height: 90, fps: 24, targetSeconds: 1 },
        }),
      );
      ok(
        await api.videos.create({
          projectId: p.id,
          title: '森林小路',
          brief: '清晨森林小路，持续前行',
          productionMode: 'continuous',
        }),
      );
    }, server.url);
    await page.reload();
    await expect(page.getByLabel('完整视频内容与运镜')).not.toBeVisible();
    await page.getByRole('button', { name: '润色展开', exact: true }).click();
    await expect(page.getByLabel('完整视频内容与运镜')).toBeVisible();
    await expect(page.getByLabel('完整视频内容与运镜')).toHaveValue(/镜头沿森林/);
    await expect(page.getByLabel('文字创意')).not.toBeVisible();
    await expect(
      page.getByText('请在右上角“视频设置”中选择提示词规范。', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '视频设置', exact: true }).click();
    await page.getByRole('tab', { name: '生成设置', exact: true }).click();
    await page
      .getByRole('dialog', { name: '视频设置', exact: true })
      .getByLabel('提示词规范', { exact: true })
      .selectOption('h3');
    await page.getByRole('button', { name: '保存视频设置', exact: true }).click();
    await page
      .getByRole('dialog', { name: '视频设置', exact: true })
      .getByRole('button', { name: '取消', exact: true })
      .click();
    await page.getByRole('button', { name: '拆分段落', exact: true }).click();
    await expect(page.locator('.creative-segment-summary')).toHaveCount(3);
    await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
    await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
    await expect(page.locator('[data-testid=segment-cards] .segment-select')).toHaveCount(3);
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue(/Continue moving/);
    expect(server.requests).toHaveLength(3);
    const workflow = await page.evaluate(async () => {
      const s = await window.studio.settings.list();
      if (!s.ok) throw Error(s.error.message);
      return s.value.workflows[0];
    });
    expect(workflow.promptProfileId).toBeUndefined();
    const configured = await page.evaluate(async () => {
      const p = await window.studio.projects.list();
      if (!p.ok) throw Error(p.error.message);
      const videos = await window.studio.videos.list({ projectId: p.value[0].id });
      if (!videos.ok) throw Error(videos.error.message);
      return videos.value[0];
    });
    expect(configured.promptProfileId).toBe('h3');
    expect(workflow.maxSeconds).toBe(10);
    await page.locator('[data-testid=segment-cards] .segment-select').nth(2).click();
    await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toBeDisabled();
    await expect(
      page.getByText('请先采用上一段结果，下一段会自动使用尾帧。', { exact: true }),
    ).toBeVisible();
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
