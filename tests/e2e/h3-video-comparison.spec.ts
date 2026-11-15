import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { launchDesktop, closeDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { openDatabase } from '../../src/storage/database';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { WorkflowService } from '../../src/features/workflows/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ProjectService } from '../../src/features/projects/service';
import { H3ToolService } from '../../src/features/h3-tool/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('two history videos share playback, seeking, speed and stop at the shorter duration', async () => {
  test.setTimeout(120000);
  const directory = mkdtempSync(join(tmpdir(), 'mk-video-compare-'));
  const database = openDatabase(join(directory, 'studio.sqlite'));
  const assets = new AssetService(database, join(directory, 'media'));
  const settings = new SettingsService(database, directory, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'offline',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  new WorkflowService(database).save({
    name: 'H3',
    serviceId: service.id,
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
    template: {
      '1': {
        class_type: 'MiniMaxH3TextToVideo',
        inputs: { prompt: '', length: 5, width: 640, height: 360 },
      },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt' },
      { source: 'durationSeconds', nodeId: '1', input: 'length' },
      { source: 'width', nodeId: '1', input: 'width' },
      { source: 'height', nodeId: '1', input: 'height' },
    ],
    outputNodes: ['1'],
  });
  const jobs = new GenerationService(
    database,
    new ProjectService(database),
    assets,
    settings,
    () => {},
  );
  const tool = new H3ToolService(database, assets.media, settings, jobs, new LlmClient(), () => {});
  const ids: string[] = [];
  try {
    for (const seconds of [4, 6, 5]) {
      const path = join(directory, `video-${seconds}.mp4`);
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `testsrc2=s=160x90:r=24:d=${seconds}`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        path,
      ]);
      const file = await assets.media.importFile(path);
      const job = await tool.create({ ...DEFAULT_H3_INPUT, seconds, prompt: `对比 ${seconds}` });
      const resultId = randomUUID();
      database.put(
        'result',
        resultId,
        { jobId: job.id, projectId: job.projectId, fileId: file.id },
        0,
        job.id,
      );
      database.put(
        'job',
        job.id,
        { ...job, status: 'succeeded', resultIds: [resultId] },
        job.revision,
      );
      ids.push(job.id);
    }
  } finally {
    database.close();
  }
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除历史记录', exact: true })).toHaveCount(3);
    const preview = page.getByLabel('生成视频预览', { exact: true });
    await expect(preview).toHaveAttribute('src', /.+/);
    const previewSource = await preview.getAttribute('src');
    await page.getByRole('button', { name: '对比视频', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除历史记录', exact: true })).toHaveCount(0);
    const open = page.getByRole('button', { name: '同步对比', exact: true });
    await expect(open).toBeDisabled();
    const firstCard = page.getByRole('button', { name: `选择对比视频 ${ids[0]}`, exact: true });
    const firstCheckbox = page.getByRole('checkbox', {
      name: `选择对比视频 ${ids[0]}`,
      exact: true,
    });
    await firstCard.click();
    await expect(firstCheckbox).toBeChecked();
    await expect(firstCard).toHaveAttribute('aria-pressed', 'true');
    await expect(firstCard).toHaveClass(/selected/);
    await firstCard.click();
    await expect(firstCheckbox).not.toBeChecked();
    await expect(firstCard).toHaveAttribute('aria-pressed', 'false');
    await firstCard.press('Space');
    await expect(firstCheckbox).toBeChecked();
    await expect(open).toBeDisabled();
    await page.getByRole('button', { name: `选择对比视频 ${ids[1]}`, exact: true }).click();
    await expect(preview).toHaveAttribute('src', previewSource!);
    await expect(
      page.getByRole('checkbox', { name: `选择对比视频 ${ids[2]}`, exact: true }),
    ).toBeDisabled();
    await preview.evaluate(async (element: HTMLVideoElement) => {
      await element.play();
    });
    await open.click();
    expect(await preview.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
    const dialog = page.getByRole('dialog', { name: '视频同步对比', exact: true });
    const videos = dialog.locator('video');
    const play = dialog.getByRole('button', { name: '同步播放', exact: true });
    await expect(play).toBeEnabled();
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        elements.every((video) => video.muted),
      ),
    ).toBe(true);
    await selectOption(dialog.getByRole('combobox', { name: '对比播放倍速', exact: true }), '0.5');
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        elements.map((video) => video.playbackRate),
      ),
    ).toEqual([0.5, 0.5]);
    await selectOption(dialog.getByRole('combobox', { name: '对比声音来源', exact: true }), '1');
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        elements.map((video) => video.muted),
      ),
    ).toEqual([true, false]);
    await play.click();
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => !video.paused && video.currentTime > 0.2),
        ),
      )
      .toBe(true);
    // 人为制造解码漂移，确认共同时间轴会主动把右侧拉回左侧。
    await videos.nth(1).evaluate((video: HTMLVideoElement) => {
      video.currentTime += 0.35;
    });
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          Math.abs(elements[0].currentTime - elements[1].currentTime),
        ),
      )
      .toBeLessThan(0.12);
    await dialog.getByRole('button', { name: '同步暂停', exact: true }).click();
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        elements.every((video) => video.paused),
      ),
    ).toBe(true);
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        Math.abs(elements[0].currentTime - elements[1].currentTime),
      ),
    ).toBeLessThan(0.12);
    const progress = dialog.getByRole('slider', { name: '同步播放进度', exact: true });
    await progress.evaluate((element) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        element,
        '1.25',
      );
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => Math.abs(video.currentTime - 1.25) < 0.03),
        ),
      )
      .toBe(true);
    await play.click();
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => !video.paused),
        ),
      )
      .toBe(true);
    // 一路进入缓冲时两路一起暂停，可播事件后共同恢复。
    await videos.nth(1).dispatchEvent('waiting');
    expect(
      await videos.evaluateAll((elements: HTMLVideoElement[]) =>
        elements.every((video) => video.paused),
      ),
    ).toBe(true);
    await videos.nth(1).dispatchEvent('canplay');
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => !video.paused),
        ),
      )
      .toBe(true);
    await dialog.getByRole('button', { name: '同步暂停', exact: true }).click();
    await progress.focus();
    await progress.press('End');
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => Math.abs(video.currentTime - 4) < 0.03),
        ),
      )
      .toBe(true);
    await dialog.getByRole('button', { name: '回到开头', exact: true }).click();
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => video.currentTime === 0 && video.paused),
        ),
      )
      .toBe(true);
    await selectOption(dialog.getByRole('combobox', { name: '对比播放倍速', exact: true }), '2');
    await play.click();
    await expect
      .poll(
        () =>
          videos.evaluateAll((elements: HTMLVideoElement[]) =>
            elements.every((video) => video.paused && Math.abs(video.currentTime - 4) < 0.03),
          ),
        { timeout: 10000 },
      )
      .toBe(true);
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(dialog).toHaveCSS('opacity', '1');
    const layout = await videos.evaluateAll((elements: HTMLVideoElement[]) =>
      elements.map((element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top };
      }),
    );
    expect(layout[0].right).toBeLessThan(layout[1].left);
    expect(layout[0].top).toBe(layout[1].top);
    await page.screenshot({
      path: join(tmpdir(), 'mk-video-comparison.png'),
      animations: 'disabled',
    });
    await play.click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await open.click();
    await expect(play).toBeEnabled();
    await expect
      .poll(() =>
        videos.evaluateAll((elements: HTMLVideoElement[]) =>
          elements.every((video) => video.paused && video.currentTime === 0),
        ),
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '取消对比', exact: true }).click();
    await expect(page.getByRole('button', { name: '删除历史记录', exact: true })).toHaveCount(3);
    await expect(page.getByRole('checkbox', { name: /^选择对比视频/ })).toHaveCount(0);
    await page.getByRole('button', { name: `预览历史视频 ${ids[0]}`, exact: true }).click();
    await expect(preview).not.toHaveAttribute('src', previewSource!);
    expect(errors).toEqual([]);
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
