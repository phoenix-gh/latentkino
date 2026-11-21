import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync, readFileSync, copyFileSync } from 'node:fs';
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
import { continuousServer } from './helpers/continuous-server';
import { createFrameFixture } from '../helpers/continuous-fixture';
import { queueOpenDialog, queueSaveDialog } from './helpers/native-dialogs';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';

test('toolbox inserts saved prompt fragments and project camera terms', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-tool-fragments-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  db.put('prompt_fragment', randomUUID(), {
    name: '晨光',
    content: '柔光\n<D>你好</D>',
    tags: [],
    builtin: false,
  });
  db.close();
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    const video = page.getByLabel('视频提示词', { exact: true });
    await video.click({ button: 'right' });
    const picker = page.getByRole('dialog', { name: '插入提示词' });
    await picker.getByRole('button', { name: '特写', exact: true }).click();
    await picker.getByRole('tab', { name: '自定义片段' }).click();
    await picker.getByRole('button', { name: '晨光' }).click();
    await expect(video).toContainText('特写，柔光');
    await expect(video).toContainText('<D>你好</D>');
    await page.keyboard.press('Escape');
    await page.locator('.sidebar').getByRole('button', { name: '图片生成', exact: true }).click();
    const image = page.getByLabel('图片提示词', { exact: true });
    await image.fill('背景');
    await image.click({ button: 'right' });
    await picker.getByRole('button', { name: '晨光' }).click();
    await expect(image).toHaveValue('背景柔光\n<D>你好</D>');
  } finally {
    await closeDesktop(app);
    rmSync(root, { recursive: true, force: true });
  }
});
test('project and toolbox tabs keep separate navigation and restore the project page', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-navigation-'));
  const db = openDatabase(join(root, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: '导航项目' });
  projects.createVideo({ projectId: project.id, title: '视频一' });
  db.close();
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '共享素材', exact: true }).click();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(page.getByLabel('切换项目', { exact: true })).toHaveCount(0);
    await expect(page.locator('.stage-nav')).toHaveCount(0);
    await expect(
      page.locator('.sidebar').getByRole('button', { name: '视频生成', exact: true }),
    ).toBeVisible();
    await page.getByRole('tab', { name: '项目', exact: true }).click();
    await expect(page.locator('.project-nav button.active')).toHaveText('共享素材');
    await expect(page.getByLabel('切换项目', { exact: true })).toContainText('导航项目');
  } finally {
    await closeDesktop(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test('H3 tool works without a project, validates on generate and retains mode drafts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-h3-ui-'));
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'H3 视频生成', exact: true })).toBeVisible();
    expect(
      await page
        .locator('.main-workspace')
        .evaluate((element) => getComputedStyle(element).paddingLeft),
    ).toBe('32px');
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 800),
    );
    await expect
      .poll(() =>
        page.getByRole('button', { name: '生成视频', exact: true }).evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.top >= 0 && bounds.bottom <= innerHeight;
        }),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page
          .locator('.h3-mode-cards')
          .evaluate((element) => element.getBoundingClientRect().height),
      )
      .toBeLessThanOrEqual(40);
    await expect
      .poll(() =>
        page
          .locator('.h3-tool-editor')
          .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft)),
      )
      .toBeGreaterThan(0);
    await expect
      .poll(() =>
        page
          .locator('.app-header')
          .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft)),
      )
      .toBeGreaterThan(0);
    await expect(page.getByLabel('工作流', { exact: true })).toHaveCount(0);
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await expect(prompt).toHaveAttribute('contenteditable', 'true');
    const mediaBounds = await page
      .getByRole('region', { name: '生成素材', exact: true })
      .boundingBox();
    const promptBounds = await prompt.boundingBox();
    expect(mediaBounds!.y + mediaBounds!.height).toBeLessThan(promptBounds!.y);
    await page.getByRole('button', { name: '生成视频', exact: true }).click();
    await expect(page.getByText('请先填写提示词。', { exact: true })).toBeVisible();
    await prompt.fill('保留镜头运动，替换角色');
    for (let index = 0; index < 6; index += 1)
      await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    await expect
      .poll(() =>
        page
          .getByRole('button', { name: '生成视频', exact: true })
          .evaluate((element) => element.getBoundingClientRect().bottom <= innerHeight),
      )
      .toBe(true);
    await page.locator('.h3-tool-editor').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByRole('radio', { name: '参考', exact: true })).toBeInViewport();
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeInViewport();
    await page.locator('.h3-tool-editor').evaluate((element) => {
      element.scrollTop = 0;
    });
    for (let index = 6; index > 0; index -= 1)
      await page.getByRole('button', { name: `删除镜头 ${index}`, exact: true }).click();
    await page.getByLabel('时长（秒）', { exact: true }).fill('5');
    await page.getByRole('radio', { name: '首尾帧', exact: true }).click();
    await page.getByRole('button', { name: '生成视频', exact: true }).click();
    await expect(page.getByText('请选择首帧图片。', { exact: true })).toBeVisible();
    await page.getByRole('radio', { name: '参考', exact: true }).click();
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await expect(page.getByRole('button', { name: '添加参考视频', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '添加参考音频', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '关闭选择素材', exact: true }).click();
    await page.getByRole('button', { name: '生成视频', exact: true }).click();
    await expect(page.getByText('请至少选择一份参考素材。', { exact: true })).toBeVisible();
    await page.getByLabel('自动整理为 H3 格式后生成', { exact: true }).check();
    await page.getByLabel('时长（秒）', { exact: true }).fill('8');
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(prompt).toHaveText('保留镜头运动，替换角色');
    await expect(page.getByRole('radio', { name: '参考', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('8');
    await expect(page.getByLabel('自动整理为 H3 格式后生成', { exact: true })).toBeChecked();
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '生成图片素材', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '生成图片素材', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '关闭生成图片素材', exact: true }).click();
    const db = openDatabase(join(root, 'studio.sqlite'));
    expect(db.list('project')).toHaveLength(0);
    db.close();
  } finally {
    await closeDesktop(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test('H3 history restores source prompt and parameters without submitting again', async () => {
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
  db.put('job', job.id, { ...job, status: 'succeeded' }, job.revision);
  db.close();
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(
      page
        .getByRole('region', { name: '生成历史', exact: true })
        .getByRole('button', { name: `预览历史视频 ${job.id}`, exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '恢复本次输入', exact: true }).click();
    await expect(page.getByLabel('视频提示词', { exact: true })).toHaveText('历史中的原始提示词');
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('8');
    await expect(page.getByLabel('分辨率', { exact: true })).toContainText('480p');
    await expect(page.getByLabel('画面比例', { exact: true })).toContainText('9:16');
    await expect(page.getByRole('combobox', { name: '种子模式', exact: true })).toContainText(
      '固定',
    );
    await expect(page.getByRole('combobox', { name: '种子模式', exact: true })).toHaveAttribute(
      'title',
      /42/,
    );
  } finally {
    await closeDesktop(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test('H3 reference generation imports native files, previews, saves and uses dialog-generated images', async ({}, testInfo) => {
  const root = mkdtempSync(join(tmpdir(), 'mk-h3-complete-'));
  const source = await createFrameFixture({ directory: root, kind: 'cfr', audio: true });
  const referencePath = join(root, '运镜参考.mp4');
  copyFileSync(source, referencePath);
  const imagePath = join(root, 'reference.png');
  await runMediaTool(resolveToolPath('ffmpeg'), ['-y', '-i', source, '-frames:v', '1', imagePath]);
  const server = await continuousServer(source, imagePath);
  const db = openDatabase(join(root, 'studio.sqlite'));
  const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
  const service = settings.saveComfyService({
    name: 'H3 test server',
    baseUrl: server.url,
    headers: [],
    enabled: true,
  });
  const mappings = [
    { source: 'prompt', nodeId: '1', input: 'prompt', required: true },
    { source: 'durationSeconds', nodeId: '1', input: 'duration' },
    { source: 'width', nodeId: '1', input: 'width' },
    { source: 'height', nodeId: '1', input: 'height' },
  ];
  db.put('workflow', randomUUID(), {
    name: 'H3 Reference',
    serviceId: service.id,
    enabled: true,
    outputType: 'video',
    modes: ['Reference'],
    template: {
      '1': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: {
          prompt: '',
          duration: 5,
          width: 0,
          height: 0,
          'ref_videos.ref_video_1': ['2', 0],
          'ref_images.ref_image_1': ['3', 0],
        },
      },
      '2': { class_type: 'VHS_LoadVideo', inputs: { video: '' } },
      '3': { class_type: 'LoadImage', inputs: { image: '' } },
    },
    mappings,
    listBindings: [
      {
        source: 'referenceVideos',
        mediaKind: 'video',
        nodeId: '1',
        inputPattern: 'ref_videos.ref_video_{n}',
        startIndex: 1,
        loader: { nodeId: '2', input: 'video' },
      },
      {
        source: 'referenceImages',
        mediaKind: 'image',
        nodeId: '1',
        inputPattern: 'ref_images.ref_image_{n}',
        startIndex: 1,
        loader: { nodeId: '3', input: 'image' },
      },
    ],
    outputNodes: ['1'],
    minSeconds: 4,
    maxSeconds: 15,
    durationOptions: [],
    maxReferences: 9,
  });
  const imageWorkflow = db.put('workflow', randomUUID(), {
    name: 'Image fixture',
    serviceId: service.id,
    enabled: true,
    outputType: 'image',
    modes: [],
    template: {
      '1': {
        class_type: 'SaveImage',
        inputs: { prompt: '', duration: 5, width: 0, height: 0, ref_image_1: ['2', 0] },
      },
      '2': { class_type: 'LoadImage', inputs: { image: '' } },
    },
    mappings,
    listBindings: [
      {
        source: 'referenceImages',
        mediaKind: 'image',
        nodeId: '1',
        inputPattern: 'ref_image_{n}',
        startIndex: 1,
        loader: { nodeId: '2', input: 'image' },
      },
    ],
    outputNodes: ['1'],
    minSeconds: 1,
    maxSeconds: 15,
    durationOptions: [],
    maxReferences: 9,
  }).data;
  settings.setImageGenerationDefaults({ source: 'workflow', workflowId: imageWorkflow.id });
  db.close();
  const app = await launchDesktop(root);
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await page.getByRole('radio', { name: '参考', exact: true }).click();
    await queueOpenDialog(app, { paths: [referencePath] });
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '添加参考视频', exact: true }).click();
    await expect(page.getByText('视频1', { exact: true })).toBeVisible();
    const prompt = page.getByLabel('视频提示词', { exact: true });
    await prompt.fill('保留 ');
    await prompt.pressSequentially('@');
    await page.getByRole('option', { name: '@运镜参考', exact: true }).click();
    await prompt.pressSequentially('的运镜');
    await expect(prompt.locator('[data-type="mention"]')).toHaveText('@运镜参考');
    await page.getByLabel('时长（秒）', { exact: true }).fill('8');
    await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    await page.getByLabel('镜头 1 描述', { exact: true }).fill('跟随人物向前');
    await page.getByRole('button', { name: '添加镜头', exact: true }).click();
    await page.getByLabel('镜头 2 描述', { exact: true }).fill('缓慢拉远');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).fill('3');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).press('Tab');
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('2.00');
    await page.getByLabel('镜头 2 持续时间（秒）', { exact: true }).fill('5');
    await page.getByLabel('镜头 2 持续时间（秒）', { exact: true }).press('Tab');
    await expect(page.getByLabel('时长（秒）', { exact: true })).toHaveValue('8');
    await page.getByRole('button', { name: '生成视频', exact: true }).click();
    await page.getByRole('button', { name: 'ComfyUI', exact: true }).click();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    const preview = page.getByLabel('生成视频预览', { exact: true });
    await expect(preview).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('region', { name: '生成历史', exact: true })).not.toContainText(
      '@[',
    );
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLVideoElement).readyState))
      .toBeGreaterThan(0);
    expect(server.submissions[0].inputs.prompt).toBe(
      '保留 <Video 1> 的运镜\n\n镜头时间线：\n00-03s：跟随人物向前\n03-08s：缓慢拉远',
    );
    expect(server.submissions[0].inputs.duration).toBe(8);
    expect(server.uploads).toBe(1);
    await expect(page.getByLabel('镜头 1 描述', { exact: true })).toHaveText('跟随人物向前');
    await page.getByRole('button', { name: '播放镜头 1', exact: true }).click();
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).fill('0.5');
    await page.getByLabel('镜头 1 持续时间（秒）', { exact: true }).press('Tab');
    await page.getByRole('button', { name: '播放镜头 1', exact: true }).click();
    await expect
      .poll(() =>
        preview.evaluate((element) => {
          const video = element as HTMLVideoElement;
          return video.paused && video.currentTime >= 0.5;
        }),
      )
      .toBe(true);
    await preview.evaluate((element) => (element as HTMLVideoElement).play());
    await expect
      .poll(() => preview.evaluate((element) => (element as HTMLVideoElement).ended))
      .toBe(true);
    await page.getByRole('button', { name: '恢复本次输入', exact: true }).click();
    await expect(page.getByLabel('镜头 1 持续时间（秒）', { exact: true })).toHaveValue('3.00');
    await expect(page.getByLabel('镜头 2 持续时间（秒）', { exact: true })).toHaveValue('5.00');
    const savedPath = join(root, 'saved.mp4');
    await queueSaveDialog(app, { path: savedPath });
    await page.getByRole('button', { name: '保存视频', exact: true }).click();
    await expect.poll(() => existsSync(savedPath)).toBe(true);
    await expect
      .poll(() => {
        try {
          return readFileSync(savedPath).equals(readFileSync(source));
        } catch {
          return false;
        }
      })
      .toBe(true);
    await page.getByRole('button', { name: '选择素材', exact: true }).click();
    await page.getByRole('button', { name: '生成图片素材', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '生成图片素材', exact: true });
    await dialog.getByLabel('图片提示词', { exact: true }).fill('一位穿红衣服的角色');
    await dialog.getByRole('button', { name: '生成图片', exact: true }).click();
    await dialog
      .getByRole('button', { name: '使用这张图片', exact: true })
      .click({ timeout: 20000 });
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('图1', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '分镜图', exact: true }).click();
    await page.getByRole('tab', { name: 'English', exact: true }).click();
    await page
      .getByLabel('English 分镜图提示词', { exact: true })
      .fill('A pencil storyboard with two sequential shots');
    await page.getByRole('button', { name: '生成宫格故事板', exact: true }).click();
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeEnabled({
      timeout: 20000,
    });
    await page.getByRole('button', { name: '采用此版本', exact: true }).click();
    await page.getByRole('button', { name: '生成视频', exact: true }).click();
    await page.getByRole('tab', { name: '视频', exact: true }).click();
    await expect.poll(() => server.submissions.length).toBe(4);
    expect(server.submissions[3].inputs.prompt).toContain('<Picture 2>');
    expect(server.submissions[3].inputs.prompt).toContain('不保留格线');
    await expect(preview).toBeVisible({ timeout: 20000 });
    await page.getByRole('button', { name: '编辑镜头 1 分镜图', exact: true }).click();
    await expect(page.getByRole('tab', { name: '关键帧', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByRole('button', { name: '截取当前视频', exact: true }).click();
    const capture = page.getByRole('dialog', { name: '截取视频画面', exact: true });
    await expect
      .poll(() =>
        capture.locator('video').evaluate((element) => (element as HTMLVideoElement).readyState),
      )
      .toBeGreaterThan(0);
    await capture.getByRole('button', { name: '使用当前画面', exact: true }).click();
    await expect(capture).toHaveCount(0);
    await page.getByRole('button', { name: '用作首帧', exact: true }).click();
    await expect(page.getByRole('radio', { name: '首帧', exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.locator('.h3-media-card')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('h3-tool.png') });
    const verification = openDatabase(join(root, 'studio.sqlite'));
    expect(verification.list('project')).toHaveLength(0);
    expect(verification.list('job')).toHaveLength(4);
    verification.close();
  } finally {
    await closeDesktop(app);
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
