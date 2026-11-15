import { test, expect as playwrightExpect } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDesktop, closeDesktop } from './helpers/desktop';
import { openDatabase } from '../../src/storage/database';
import { H3ToolService } from '../../src/features/h3-tool/service';
import { AssetService } from '../../src/features/assets/service';
import { SettingsService } from '../../src/features/settings/service';
import { GenerationService } from '../../src/features/jobs/service';
import { ProjectService } from '../../src/features/projects/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { randomUUID } from 'node:crypto';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';
import { createFrameFixture } from '../helpers/continuous-fixture';

import { createServer } from 'vite';
import { resolve } from 'node:path';
import { WorkflowService } from '../../src/features/workflows/service';

// 冷启动时依赖预构建、媒体探测和首帧提取会串行执行，等待实际就绪而非固定延迟。
const expect = playwrightExpect.configure({ timeout: 30_000 });

test('H3 history uses first-frame grid cards and selects previews without replacing inputs', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const root = mkdtempSync(join(tmpdir(), 'mk-h3-history-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const assets = new AssetService(db, join(root, 'media'));
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'offline',
    baseUrl: 'http://127.0.0.1:1',
    headers: [],
    enabled: true,
  });
  db.put('workflow', randomUUID(), {
    name: 'H3',
    serviceId: service.id,
    enabled: true,
    outputType: 'video',
    modes: ['T2VA'],
    template: {
      '1': {
        class_type: 'MiniMaxH3TextToVideo',
        inputs: { prompt: '', length: 0, width: 0, height: 0 },
      },
    },
    mappings: [
      { source: 'prompt', nodeId: '1', input: 'prompt' },
      { source: 'durationSeconds', nodeId: '1', input: 'length' },
      { source: 'width', nodeId: '1', input: 'width' },
      { source: 'height', nodeId: '1', input: 'height' },
    ],
    outputNodes: ['1'],
    minSeconds: 4,
    maxSeconds: 15,
    durationOptions: [],
    maxReferences: 9,
  });
  const jobs = new GenerationService(db, new ProjectService(db), assets, settings, () => {});
  const tool = new H3ToolService(db, assets.media, settings, jobs, new LlmClient(), () => {});
  const job = await tool.create({
    ...DEFAULT_H3_INPUT,
    prompt: '历史中的原始提示词',
    seconds: 8,
    resolution: '480p',
    aspectRatio: '9:16',
    seed: 42,
  });
  const source = await createFrameFixture({ directory: root, kind: 'cfr', audio: false });
  const firstFile = await assets.media.importFile(source);
  const secondFile = await assets.media.importFile(source);
  const firstResultId = randomUUID();
  job.snapshot.prompt =
    'integrated_multimodal_description:\n[shot 1] <Picture 1> 角色说 <D>你好</D>\noverall_soundscape: 脚步声\nnon_diegetic_music: 无配乐';
  job.snapshot.tool!.input.autoRewrite = true;
  db.put(
    'result',
    firstResultId,
    { jobId: job.id, projectId: job.projectId, fileId: firstFile.id },
    0,
    job.id,
  );
  db.put('job', job.id, { ...job, status: 'succeeded', resultIds: [firstResultId] }, job.revision);
  const secondJob = await tool.create({
    ...DEFAULT_H3_INPUT,
    prompt: '第二条历史视频',
    seconds: 5,
  });
  const secondResultId = randomUUID();
  db.put(
    'result',
    secondResultId,
    { jobId: secondJob.id, projectId: secondJob.projectId, fileId: secondFile.id },
    0,
    secondJob.id,
  );
  db.put(
    'job',
    secondJob.id,
    { ...secondJob, status: 'succeeded', resultIds: [secondResultId] },
    secondJob.revision,
  );
  const failedJob = await tool.create({ ...DEFAULT_H3_INPUT, prompt: '失败的历史视频' });
  db.put(
    'job',
    failedJob.id,
    { ...failedJob, status: 'failed', error: '测试错误' },
    failedJob.revision,
  );
  const speechWorkflows = new WorkflowService(db);
  const speechFirst = speechWorkflows.save({
    name: '语音工作流甲',
    outputType: 'audio',
    serviceId: service.id,
    template: { '1': { class_type: 'SaveAudio', inputs: { text: '' } } },
    mappings: [{ source: 'prompt', nodeId: '1', input: 'text' }],
    modes: [],
  });
  const speechSecond = speechWorkflows.save({
    ...speechFirst,
    id: undefined,
    name: '语音工作流乙',
  });
  db.close();
  const server = await createServer({
    configFile: resolve('vite.renderer.config.ts'),
    cacheDir: join(root, 'vite-cache'),
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer!.address();
  if (!address || typeof address === 'string') throw new Error('Missing Vite address');
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (error) => console.error(error));
    await app.evaluate(
      ({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0].loadURL(url),
      'http://127.0.0.1:' + address.port,
    );
    await page.getByRole('tab', { name: '工具箱', exact: true }).click({ timeout: 60_000 });
    await page.locator('.sidebar').getByRole('button', { name: '语音生成', exact: true }).click();
    await expect(page.getByRole('heading', { name: '语音生成', exact: true })).toBeVisible();
    const speechComposer = page.locator('.speech-tool-page .image-tool-composer');
    await expect(speechComposer.locator('label')).toHaveText('配音文本');
    await expect(
      speechComposer.getByRole('button', { name: '生成语音', exact: true }),
    ).toBeVisible();
    await expect(
      speechComposer.getByRole('combobox', { name: '语音工作流', exact: true }),
    ).toBeVisible();
    await expect(speechComposer.getByRole('textbox')).toHaveCSS('border-top-width', '0px');
    await expect(speechComposer.getByRole('textbox')).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await expect(page.locator('.speech-tool-page .image-tool-footer')).toHaveCount(0);
    await page.getByLabel('配音文本', { exact: true }).fill('需要保留的配音文本');
    await expect(page.getByRole('button', { name: '生成语音', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工作流', exact: true }).click();
    await expect(page.getByRole('button', { name: '新增工作流', exact: true })).toBeVisible();
    for (const name of ['语音工作流甲', '语音工作流乙']) {
      const workflowCard = page.getByRole('region', { name: `工作流：${name}`, exact: true });
      await expect(workflowCard.getByRole('button', { name: '编辑', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '打开设置', exact: true }).click();
    await page.getByRole('tab', { name: '语音生成', exact: true }).click();
    const speechSettings = page.getByRole('region', { name: '语音生成设置', exact: true });
    await expect(page.getByRole('button', { name: '添加语音工作流', exact: true })).toHaveCount(0);
    await expect(speechSettings.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);
    await expect(speechSettings).toContainText('语音工作流甲');
    await expect(speechSettings).toContainText('语音工作流乙');
    await speechSettings
      .locator('.row')
      .filter({ hasText: '语音工作流甲' })
      .getByRole('button', { name: '设为默认', exact: true })
      .click();
    await expect(
      speechSettings.getByRole('button', { name: '默认工作流', exact: true }),
    ).toBeDisabled();
    await page.locator('.sidebar').getByRole('button', { name: '语音生成', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '语音工作流', exact: true })).toContainText(
      '语音工作流甲',
    );
    await expect(page.getByLabel('配音文本', { exact: true })).toHaveValue('需要保留的配音文本');
    await page.getByRole('combobox', { name: '语音工作流', exact: true }).click();
    await page.getByRole('option', { name: '语音工作流乙', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '语音工作流', exact: true })).toContainText(
      '语音工作流乙',
    );
    await expect(page.getByRole('button', { name: '生成语音', exact: true })).toBeEnabled();
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(page.getByRole('heading', { name: '图片生成', exact: true })).toBeVisible();
    const imageComposer = page.locator('.image-tool-composer');
    await expect(imageComposer.locator('label')).toHaveText('画面描述');
    await expect(imageComposer.getByRole('textbox', { name: '图片提示词', exact: true })).toHaveCSS(
      'border-top-width',
      '0px',
    );
    await expect(imageComposer.getByRole('textbox', { name: '图片提示词', exact: true })).toHaveCSS(
      'background-color',
      'rgba(0, 0, 0, 0)',
    );
    await expect(
      imageComposer.getByRole('button', { name: '生成图片', exact: true }),
    ).toBeVisible();
    await expect(page.locator('.image-tool-footer')).toHaveCount(0);
    await expect(
      imageComposer.getByRole('combobox', { name: '生图方式', exact: true }),
    ).toBeVisible();
    await page.getByRole('combobox', { name: '图片比例', exact: true }).click();
    await page.getByRole('option', { name: '16:9', exact: true }).click();
    await page.getByRole('combobox', { name: '图片分辨率', exact: true }).click();
    await page.getByRole('option', { name: '4K', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '图片分辨率', exact: true })).toContainText(
      '4K',
    );
    await expect(
      page.getByRole('radiogroup', { name: '图片生成模式' }).getByRole('radio'),
    ).toHaveCount(2);
    await expect(page.getByRole('button', { name: '添加镜头', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByText('请先填写图片提示词。', { exact: true })).toBeVisible();
    await page.getByLabel('图片提示词', { exact: true }).fill('图片工具草稿');
    await page.getByRole('radio', { name: '参考生图', exact: true }).click();
    await page.getByRole('button', { name: '生成图片', exact: true }).click();
    await expect(page.getByText('请至少选择一张参考图片。', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: '文生图', exact: true }).click();
    await expect(page.getByRole('button', { name: '选择素材', exact: true })).toHaveCount(0);
    await page.locator('.sidebar').getByRole('button', { name: '视频生成', exact: true }).click();
    const history = page.getByRole('region', { name: '生成历史', exact: true });
    await expect(history.locator('.h3-history-list')).toHaveCSS('display', 'grid');
    await expect(history.locator('.h3-history-item')).toHaveCount(2);
    await expect(history).toContainText('2 次生成');
    await expect(history.getByText('失败', { exact: true })).toHaveCount(0);
    await expect(history.getByText('成功', { exact: true })).toHaveCount(0);
    await expect(history.getByRole('img', { name: '生成方式：文生视频', exact: true })).toHaveCount(
      2,
    );
    await expect(history.getByText('文生视频', { exact: true })).toHaveCount(0);
    await expect(history.locator('.h3-history-caption p')).toHaveCount(0);
    await expect(history).not.toContainText('历史中的原始提示词');
    await expect(history).not.toContainText('第二条历史视频');
    const firstCard = history.getByRole('button', { name: `预览历史视频 ${job.id}`, exact: true });
    const secondCard = history.getByRole('button', {
      name: `预览历史视频 ${secondJob.id}`,
      exact: true,
    });
    for (const card of [firstCard, secondCard]) {
      const image = card.getByRole('img', { name: '生成视频首帧' });
      await expect(image).toBeVisible();
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0);
    }
    const positions = await history.locator('.h3-history-item').evaluateAll((elements) =>
      elements.map((element) => {
        const bounds = element.getBoundingClientRect();
        return { x: bounds.x, y: bounds.y };
      }),
    );
    expect(positions[1].x).toBeGreaterThan(positions[0].x);
    expect(positions[1].y).toBe(positions[0].y);
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await prompt.fill('保留正在编辑的内容');
    await firstCard.click();
    await expect(firstCard).toHaveAttribute('aria-pressed', 'true');
    const preview = page.getByLabel('生成视频预览', { exact: true });
    await expect(preview).toHaveAttribute('src', new RegExp(firstFile.id));
    await page.getByRole('button', { name: '收藏', exact: true }).click();
    await expect(page.getByRole('button', { name: '已收藏', exact: true })).toBeDisabled();
    const previewBounds = await page.locator('.h3-video-preview').boundingBox();
    expect(previewBounds!.width / previewBounds!.height).toBeCloseTo(16 / 9, 2);
    await expect(page.locator('.h3-preview-toolbar')).toHaveCSS('flex-wrap', 'nowrap');
    await page.getByRole('button', { name: '查看提示词', exact: true }).click();
    const promptDialog = page.getByRole('dialog', { name: '生成提示词', exact: true });
    await expect(
      promptDialog.getByRole('heading', { name: '原始提示词', exact: true }),
    ).toBeVisible();
    await expect(
      promptDialog.getByRole('heading', { name: 'H3 提示词（实际提交）', exact: true }),
    ).toBeVisible();
    await expect(promptDialog.locator('pre').first()).toContainText('历史中的原始提示词');
    await expect(promptDialog.locator('pre').last()).toContainText(job.snapshot.prompt);
    await expect(promptDialog.locator('.board-prompt-token.is-section')).toHaveText([
      'integrated_multimodal_description',
      'overall_soundscape',
      'non_diegetic_music',
    ]);
    await expect(promptDialog.locator('.board-prompt-token.is-shot')).toHaveText('[shot 1]');
    await expect(promptDialog.locator('.board-prompt-token.is-reference')).toHaveText(
      '<Picture 1>',
    );
    await expect(promptDialog.locator('.board-prompt-token.is-dialogue')).toHaveText([
      '<D>',
      '</D>',
    ]);
    const tokenColors = await promptDialog
      .locator('.board-prompt-token')
      .evaluateAll((elements) => elements.map((element) => getComputedStyle(element).color));
    expect(new Set(tokenColors).size).toBeGreaterThanOrEqual(4);
    await expect(
      promptDialog.getByRole('textbox', { name: 'H3 提示词（实际提交）', exact: true }),
    ).toHaveAttribute('contenteditable', 'false');
    await promptDialog.getByRole('button', { name: '关闭生成提示词', exact: true }).click();
    await secondCard.click();
    await expect(secondCard).toHaveAttribute('aria-pressed', 'true');
    await expect(firstCard).toHaveAttribute('aria-pressed', 'false');
    await expect(preview).toHaveAttribute('src', new RegExp(secondFile.id));
    await expect(prompt).toHaveText('保留正在编辑的内容');
    await firstCard.click();
    await secondCard.click();
    await expect(preview).toHaveAttribute('src', new RegExp(secondFile.id));
    await page.screenshot({ path: testInfo.outputPath('history-grid.png') });
    await firstCard.click();
    await expect(preview).toHaveAttribute('src', new RegExp(firstFile.id));
    const firstCardContainer = history.locator('.h3-history-card').filter({
      has: page.getByRole('button', { name: `预览历史视频 ${job.id}`, exact: true }),
    });
    const readDb = openDatabase(join(root, 'studio.sqlite'));
    const thumbnailId = readDb.require<{ fileId: string }>(
      'thumbnail',
      `thumbnail-${firstFile.id}`,
    ).fileId;
    const thumbnailFile = readDb.require<{ root: string; relativePath: string }>(
      'file',
      thumbnailId,
    );
    readDb.close();
    await firstCardContainer.getByRole('button', { name: '删除历史记录', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: '删除历史记录', exact: true });
    await expect(confirmation).toContainText('无法恢复');
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    await expect(firstCard).toBeVisible();
    expect(existsSync(join(firstFile.root, firstFile.relativePath))).toBe(true);
    await firstCardContainer.getByRole('button', { name: '删除历史记录', exact: true }).click();
    await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(firstCard).toHaveCount(0);
    await expect(history.locator('.h3-history-item')).toHaveCount(1);
    await expect(history).toContainText('1 次生成');
    expect(existsSync(join(firstFile.root, firstFile.relativePath))).toBe(false);
    expect(existsSync(join(thumbnailFile.root, thumbnailFile.relativePath))).toBe(false);
    const deletedDb = openDatabase(join(root, 'studio.sqlite'));
    expect(deletedDb.get('job', job.id)).toBeUndefined();
    expect(deletedDb.get('result', firstResultId)).toBeUndefined();
    expect(deletedDb.get('file', firstFile.id)).toBeUndefined();
    expect(deletedDb.get('file', thumbnailId)).toBeUndefined();
    deletedDb.close();
    await secondCard.click();
    await expect(preview).toHaveAttribute('src', new RegExp(secondFile.id));
    await expect(prompt).toHaveText('保留正在编辑的内容');
    await page.locator('.sidebar').getByRole('button', { name: '收藏库', exact: true }).click();
    await expect(page.getByRole('heading', { name: '收藏库', exact: true })).toBeVisible();
    await expect(page.locator('.favorites-card')).toHaveCount(1);
    await page.getByRole('tab', { name: '图片 · 0', exact: true }).click();
    await expect(page.locator('.favorites-card')).toHaveCount(0);
    await page.getByRole('tab', { name: '视频 · 1', exact: true }).click();
    await expect(page.locator('.favorites-card img')).toBeVisible();
    await page.getByRole('button', { name: '移除收藏', exact: true }).click();
    const removeFavorite = page.getByRole('alertdialog');
    await expect(removeFavorite).toContainText('原生成记录不受影响');
    await removeFavorite.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.locator('.favorites-card')).toHaveCount(1);
  } finally {
    await closeDesktop(app);
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
