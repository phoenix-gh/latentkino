import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchDesktop } from './helpers/desktop';
import { continuousServer } from './helpers/continuous-server';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('text-only first, exact manual continuation, failure recovery and native range export', async () => {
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
            promptProfileId: 'h3',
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
    await expect(page.getByLabel('使用起始图（可选）')).not.toBeChecked();
    await page.getByRole('heading', { name: '完整内容', exact: true }).click();
    await page
      .getByLabel('完整视频内容与运镜')
      .fill('沿林间小路穿过树林，抵达溪边后沿溪流继续前行。');
    await page.getByLabel('目标视频时长（秒，可选）').fill('3');
    await page.getByRole('button', { name: '拆分段落', exact: true }).click();
    await expect(page.locator('.creative-segment-summary')).toHaveCount(3);
    await expect(page.getByRole('heading', { name: '创意开发', exact: true })).toBeVisible();
    await page.screenshot({
      path: 'docs/verification/screenshots/creative-development-segments.png',
    });
    await page.getByRole('heading', { name: '完整内容', exact: true }).click();
    const content = await page.getByLabel('完整视频内容与运镜').inputValue();
    await page.getByLabel('完整视频内容与运镜').fill(content + '改变结尾。');
    await expect(page.getByRole('button', { name: '确认并进入生成', exact: true })).toBeDisabled();
    await expect(
      page.locator('.creative-step>summary').filter({ hasText: '内容已修改，需核对' }),
    ).toBeVisible();
    await page.getByLabel('完整视频内容与运镜').fill(content);
    await page.getByRole('heading', { name: '段落规划', exact: true }).click();
    await page.locator('.creative-segment-summary').first().click();
    await page.getByLabel('段落名称', { exact: true }).fill('沿林间小路前行');
    await page.getByRole('button', { name: '保存段落', exact: true }).click();
    await expect(page.locator('.creative-segment-summary').first()).toContainText('沿林间小路前行');
    await page.getByRole('button', { name: '确认并进入生成', exact: true }).click();
    await expect(page.locator('.continuous-planning')).toHaveCount(0);
    await expect(page.locator('[data-testid=segment-cards] .segment-select')).toHaveCount(3);
    await page.locator('[data-testid=segment-cards] .segment-select').nth(2).click();
    await expect(page.getByLabel('本段画面与运动描述')).toHaveValue('沿溪流继续前行');
    await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toBeDisabled();
    await page.locator('[data-testid=segment-cards] .segment-select').first().click();
    await page.screenshot({ path: 'docs/verification/screenshots/continuous-generation-plan.png' });
    await page.getByLabel('本次生成时长（秒）').fill('1');
    const release = server.holdNext();
    await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
    await expect.poll(() => server.requests.length).toBe(2);
    await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toHaveAttribute(
      'data-loading',
      'true',
    );
    await expect(page.getByText('正在处理，请稍候。', { exact: true })).toHaveCount(0);
    await page.getByLabel('最终提示词 · English').fill('Keep my manual edit.');
    await page.getByLabel('本段画面与运动描述').fill('保留我新编辑的持续运动。');
    release();
    await expect(page.getByRole('button', { name: '编写本段提示词', exact: true })).toBeEnabled();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue('Keep my manual edit.');
    await expect(page.getByLabel('本段画面与运动描述')).toHaveValue('保留我新编辑的持续运动。');
    await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue(/Continue moving/);
    await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await expect(page.getByRole('button', { name: '生成当前段落', exact: true })).toHaveAttribute(
      'data-loading',
      'true',
    );
    await expect(page.locator('.continuous-results')).toHaveCount(0);
    await page.getByRole('button', { name: '采用此版本', exact: true }).click({ timeout: 25000 });
    for (let i = 0; i < 2; i++) {
      await page.getByRole('button', { name: '选择接续点', exact: true }).click();
      const slider = page.getByRole('slider', { name: '接续帧位置' });
      await expect(slider).toHaveAttribute('max', '23');
      await slider.press('Home');
      for (let n = 0; n < 11; n++) await slider.press('ArrowRight');
      await expect(slider).toHaveValue('11');
      await page.getByRole('button', { name: '准备下一段', exact: true }).click();
      await page.getByRole('button', { name: '编写本段提示词', exact: true }).click();
      if (i === 1) server.failNext();
      await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
      if (i === 1) {
        await expect(page.getByText('失败', { exact: true }).first()).toBeVisible({
          timeout: 25000,
        });
        const before = await page.evaluate(async () => {
          const r = await window.studio.projects.list();
          if (!r.ok) throw Error();
          const v = await window.studio.videos.list({ projectId: r.value[0].id });
          if (!v.ok) throw Error();
          const w = await window.studio.videos.get({ videoId: v.value[0].id });
          return w.ok ? w.value.segments.filter((s) => s.adoptedResultId).length : 0;
        });
        expect(before).toBe(2);
        await page.getByRole('button', { name: '生成当前段落', exact: true }).click();
      }
      await page
        .getByRole('button', { name: '采用此版本', exact: true })
        .first()
        .click({ timeout: 25000 });
      await expect(page.getByRole('button', { name: '选择接续点', exact: true })).toBeVisible();
    }
    expect(server.submissions.map((s) => s.inputs.mode)).toEqual(['T2VA', 'I2VA', 'I2VA', 'I2VA']);
    expect(server.uploads).toBe(3);
    const contexts = server.requests.map((r) =>
      JSON.parse(
        typeof r.messages[1].content === 'string'
          ? r.messages[1].content
          : r.messages[1].content
              .filter((p: any) => p.type === 'text')
              .map((p: any) => p.text)
              .join(''),
      ),
    );
    expect(contexts[0].motion_intent).toContain('抵达溪边');
    expect(contexts.filter((c) => c.segment_index === 2).at(-1).shot_description).toBe(
      '保持前进抵达溪边',
    );
    expect(contexts.filter((c) => c.segment_index === 3).at(-1).shot_description).toBe(
      '沿溪流继续前行',
    );
    await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
    await expect(page.locator('.timeline-editor')).toBeVisible();
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, target);
    await page.getByRole('button', { name: '导出成片', exact: true }).click();
    await expect.poll(() => existsSync(target), { timeout: 30000 }).toBe(true);
    expect(Math.abs((await probeMedia(target)).durationSeconds - 2)).toBeLessThanOrEqual(1 / 24);
    await page.screenshot({ path: 'docs/verification/screenshots/continuous-export.png' });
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
