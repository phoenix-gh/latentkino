import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';
import { runMediaTool, resolveToolPath, probeMedia } from '../../src/features/media/process';
test('desktop completes confirmed authoring, remote generation, adoption and component export', async () => {
  test.setTimeout(240000);
  const data = mkdtempSync(join(tmpdir(), 'mk-pipeline-')),
    clip = join(data, 'fixture.mp4'),
    target = join(data, '导出成片.mp4');
  mkdirSync(join(data, 'media'));
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=320x180:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '1',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    clip,
  ]);
  let submissions = 0;
  const accepted = new Map<string, unknown>();
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/chat/completions') {
      const system = body.messages[0].content;
      let content = '女孩发现一扇发光的木门，轻轻推开。';
      if (system.includes('按叙事分镜'))
        content = JSON.stringify([{ title: '发现木门', description: '女孩推开木门', seconds: 1 }]);
      else if (system.includes('提取需要保持一致')) content = '[]';
      else if (system.includes('包含 zh、en'))
        content = JSON.stringify({
          zh: '女孩推开木门，林间鸟鸣。',
          en: 'A girl opens a wooden door. Forest birdsong.',
        });
      else if (system.includes('assetNames'))
        content = JSON.stringify([
          {
            title: '发现木门',
            description: '女孩推开木门',
            seconds: 1,
            zh: '女孩推开木门，林间鸟鸣。',
            en: 'A girl opens a wooden door. Forest birdsong.',
            assetNames: [],
          },
        ]);
      if (system.includes('当前只处理')) await new Promise((r) => setTimeout(r, 800));
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    } else if (req.url === '/object_info') res.end(JSON.stringify({ SaveVideo: {} }));
    else if (req.url === '/prompt') {
      expect(body.prompt['1'].inputs.mode).toBe('T2VA');
      submissions++;
      accepted.set(body.prompt_id, {
        outputs: { '1': { videos: [{ filename: 'fixture.mp4', type: 'output' }] } },
        status: { completed: true, status_str: 'success' },
      });
      res.end(JSON.stringify({ prompt_id: body.prompt_id }));
    } else if (req.url?.startsWith('/history/')) {
      const id = req.url.slice(9);
      res.end(JSON.stringify(accepted.has(id) ? { [id]: accepted.get(id) } : {}));
    } else if (req.url?.startsWith('/view?')) {
      res.setHeader('Content-Type', 'video/mp4');
      res.end(readFileSync(clip));
    } else if (req.url === '/queue')
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
    else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined),
  ) as Record<string, string>;
  const packaged = process.env.MK_STUDIO_PACKAGED,
    executablePath =
      process.env.MK_STUDIO_TEST_EXE ??
      (packaged
        ? join(process.cwd(), 'out/MK Video Studio-win32-x64/mk-video-studio.exe')
        : undefined);
  const app = await electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: {
      ...env,
      ...(executablePath ? { PATH: '' } : {}),
      MK_STUDIO_DATA: data,
      MK_STUDIO_TEST: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.application');
    await page.setViewportSize({ width: 1672, height: 1000 });
    await queueOpenDialog(app, { paths: [join(data, 'media')] });
    await page.evaluate(() => window.studio.system.chooseMediaRoot());
    await page.evaluate(async (baseUrl) => {
      const api = (window as any).studio,
        ok = (r: any) => {
          if (!r.ok) throw Error(r.error.message);
          return r.value;
        };
      const provider = ok(
        await api.settings.saveProvider({
          name: '测试 LLM',
          baseUrl: baseUrl + '/v1',
          apiKey: '',
          headers: [],
          enabled: true,
          models: [{ id: 'test', name: '测试模型', model: 'mock', timeoutMs: 10000 }],
        }),
      ); // Deliberately leave the default unset: the sole enabled model must work.
      const service = ok(
        await api.settings.saveComfyService({
          name: '测试服务',
          baseUrl,
          headers: [],
          enabled: true,
        }),
      );
      const workflow = ok(
        await api.workflows.save({
          name: '测试视频',
          serviceId: service.id,
          outputType: 'video',
          modes: ['T2VA'],
          template: {
            '1': {
              class_type: 'SaveVideo',
              inputs: { prompt: '', width: 320, height: 180, mode: '' },
            },
          },
          mappings: [
            { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
            { source: 'generationMode', nodeId: '1', input: 'mode', required: true },
          ],
          outputNodes: ['1'],
          maxSeconds: 10,
          durationOptions: [],
          maxReferences: 0,
        }),
      );
      const p = ok(await api.projects.create({ name: '完整流程验证' }));
      ok(
        await api.projects.save({
          ...p,
          mode: 'T2VA',
          videoWorkflowId: workflow.id,
          defaultSpec: { aspectRatio: '16:9', width: 320, height: 180, fps: 24, targetSeconds: 1 },
        }),
      );
      ok(
        await api.videos.create({
          projectId: p.id,
          title: '发光的门',
          brief: '女孩发现森林里发光的木门。',
        }),
      );
    }, url);
    await page.reload();
    // 分镜制作的创意与故事脚本在同一页面：打开视频即可生成脚本，确认时一并确认创意。
    await expect(page.getByRole('heading', { name: '创意与脚本', exact: true })).toBeVisible();
    await expect(page.getByLabel('创意描述')).toHaveValue('女孩发现森林里发光的木门。');
    await page.getByRole('button', { name: 'LLM 生成', exact: true }).click();
    await page.getByRole('button', { name: '确认并继续', exact: true }).click();
    await expect(page.getByRole('heading', { name: '素材准备', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '从脚本提取', exact: true }).click();
    // 本场景为纯文生视频，模型返回空素材清单，仍应允许继续规划分镜。
    await expect(page.getByRole('button', { name: '前往分镜', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '前往分镜', exact: true }).click();
    await expect(page.getByRole('heading', { name: '分镜设计', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '规划分镜', exact: true }).click();
    await page.getByRole('button', { name: '确认并继续', exact: true }).click();
    await expect(page.getByRole('heading', { name: '视频生成', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '规划段落', exact: true }).click();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue('');
    await page.getByRole('button', { name: '写中文描述', exact: true }).click();
    await expect(page.getByLabel('中文描述', { exact: true })).toHaveValue(
      '女孩发现一扇发光的木门，轻轻推开。',
    );
    // H3 改写请求会延迟返回，期间编辑区保持锁定。
    await page.getByRole('button', { name: '适配为最终提示词', exact: true }).click();
    await expect(page.getByLabel('镜头描述', { exact: true })).toBeDisabled();
    await expect(page.getByLabel('当前段生成类型')).toBeDisabled();
    await expect(page.getByLabel('最终提示词 · English')).toHaveValue(
      'A girl opens a wooden door. Forest birdsong.',
    );
    const footer = page.locator('.submit-language');
    await expect(footer.getByRole('button', { name: '生成当前段落', exact: true })).toBeVisible();
    await expect(
      page.locator('.top-actions').getByRole('button', { name: '生成当前段落', exact: true }),
    ).toHaveCount(0);
    const positions = await footer.locator('button').evaluateAll((buttons) =>
      buttons.map((b) => ({
        text: b.textContent,
        x: b.getBoundingClientRect().x,
        y: b.getBoundingClientRect().y,
      })),
    );
    expect(positions.map((p) => p.text)).toEqual(['中文', '英文', '生成当前段落']);
    expect(positions[2].x).toBeGreaterThan(positions[1].x);
    await footer.getByRole('button', { name: '生成当前段落', exact: true }).click();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '确认并生成', exact: true }).click();
    await expect(page.getByLabel('本次生成方式')).toHaveAttribute('data-value', 'T2VA');
    await expect(page.getByLabel('本次生成方式')).toBeDisabled();
    await page.getByRole('button', { name: '确认生成', exact: true }).click();
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible({
      timeout: 20000,
    });
    await page.getByRole('button', { name: '预览', exact: true }).click();
    const player = page.locator('video.full-preview');
    await expect.poll(() => player.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(320);
    await player.evaluate(async (v: HTMLVideoElement) => {
      await v.play();
      v.currentTime = 0.5;
      v.pause();
    });
    await expect
      .poll(() => player.evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThanOrEqual(0.4);
    await page.getByRole('button', { name: '关闭结果预览' }).click();
    await page.getByRole('button', { name: '采用此版本', exact: true }).click();
    await page.getByRole('button', { name: '关闭历史' }).click();
    await page.getByRole('button', { name: '预览结果', exact: true }).click();
    await expect
      .poll(() =>
        page.locator('video.full-preview').evaluate((v: HTMLVideoElement) => v.videoWidth),
      )
      .toBe(320);
    await page.getByRole('button', { name: '关闭结果预览' }).click();
    await page
      .getByRole('complementary')
      .getByRole('button', { name: '成片剪辑', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: '成片剪辑', exact: true })).toBeVisible();
    await queueSaveDialog(app, { path: target });
    await page.getByRole('button', { name: '导出成片', exact: true }).click();
    await expect.poll(() => existsSync(target), { timeout: 30000 }).toBe(true);
    expect((await probeMedia(target)).durationSeconds).toBeCloseTo(1, 1);
    expect(submissions).toBe(1);
  } finally {
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
