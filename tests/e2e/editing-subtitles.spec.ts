import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createServer } from 'node:http';
import {
  withContinuousFixture,
  createFrameFixture,
  seedResult,
} from '../helpers/continuous-fixture';
import { EditingService } from '../../src/features/editing/service';
import { noteClip } from '../../src/features/editing/note-clips';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import { launchDesktop } from './helpers/desktop';

type Fixture = Parameters<Parameters<typeof withContinuousFixture>[0]>[0];

async function adoptVideo(f: Fixture, path: string, outUs: number) {
  const segment = f.projects.workspace(f.video.id).segments[0];
  const adopted = await seedResult(f, segment.id, path);
  f.db.put(
    'segment',
    segment.id,
    {
      ...segment,
      title: '开场',
      adoptedResultId: adopted.id,
      adoptedSelection: { resultId: adopted.id, inUs: 0, outUs },
      continuityState: 'confirmed',
    },
    segment.revision,
  );
}

test('手动补字幕：空隙处新增并编辑，支持撤销重做和保存，不覆盖原字幕', async () =>
  withContinuousFixture(async (fixture) => {
    await adoptVideo(
      fixture,
      await createFrameFixture({ directory: fixture.root, kind: 'cfr', audio: true }),
      1000000,
    );
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    editor.save({
      ...editor.get(fixture.video.id).document,
      subtitles: [{ id: 'existing', startUs: 600000, endUs: 1000000, text: 'Existing line' }],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '添加字幕', exact: true })).toHaveCount(0);
      const moreSubtitles = page.getByRole('button', { name: '更多字幕选项' });
      const addManually = page.getByRole('menuitem', { name: '手动添加字幕' });
      await moreSubtitles.click();
      await expect(page.getByRole('menuitem', { name: '双语字幕' })).toBeVisible();
      await addManually.click();
      const blocks = page.locator('.edit-timeline-clip.subtitle');
      const text = page.getByLabel('字幕文字', { exact: true });
      await expect(blocks).toHaveCount(2);
      await expect(text).toBeFocused();
      await expect(page.getByLabel('字幕开始时间（秒）')).toHaveValue('0.00');
      await expect(page.getByLabel('字幕结束时间（秒）')).toHaveValue('0.60');
      await text.fill('Missing line');
      await text.press('Enter');
      await expect(page.locator('.edit-program-subtitle')).toHaveText('Missing line');
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await page.getByRole('button', { name: '撤销剪辑', exact: true }).click();
      await expect(blocks).toHaveCount(1);
      await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
      await page.getByRole('button', { name: '重做剪辑', exact: true }).click();
      await expect(blocks).toHaveCount(2);
      await expect(blocks.filter({ hasText: 'Missing line' })).toHaveCount(1);
      await moreSubtitles.click();
      await addManually.click();
      await expect(blocks).toHaveCount(2);
      await expect(text).toHaveValue('Missing line');
      await page.getByRole('button', { name: '保存剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存剪辑', exact: true })).toBeDisabled();
      const savedSubtitles = await page.evaluate(async (videoId) => {
        const response = await window.studio.editing.get({ videoId });
        if (!response.ok) throw new Error(response.error.message);
        return response.value.document.subtitles;
      }, fixture.video.id);
      expect(
        savedSubtitles?.map((subtitle) => [subtitle.startUs, subtitle.endUs, subtitle.text]),
      ).toEqual([
        [0, 600000, 'Missing line'],
        [600000, 1000000, 'Existing line'],
      ]);
    } finally {
      await app.close();
    }
  }));

test('只有占位片段时，下拉菜单仍可手动添加字幕', async () =>
  withContinuousFixture(async (fixture) => {
    const editor = new EditingService(fixture.db, fixture.projects, fixture.assets.media, () => {});
    editor.save({
      ...editor.get(fixture.video.id).document,
      clips: [
        noteClip({
          id: 'opening',
          kind: '开场',
          title: '片头',
          hint: '',
          placement: 'start',
          durationUs: 1000000,
          suggestions: [],
        }),
      ],
    });
    const app = await launchDesktop(fixture.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await expect(page.getByRole('button', { name: '自动生成字幕' })).toBeDisabled();
      await page.getByRole('button', { name: '更多字幕选项' }).click();
      await expect(page.getByRole('menuitem', { name: '双语字幕' })).toBeDisabled();
      await page.getByRole('menuitem', { name: '手动添加字幕' }).click();
      await expect(page.getByLabel('字幕文字', { exact: true })).toBeFocused();
      await expect(page.locator('.edit-timeline-clip.subtitle')).toHaveCount(1);
    } finally {
      await app.close();
    }
  }));

test('字幕轨：选中字幕修改文字，监视器叠加当前字幕；没有识别模型时提示先去设置', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    await adoptVideo(
      f,
      await createFrameFixture({ directory: f.root, kind: 'cfr', audio: true }),
      1000000,
    );
    const editor = new EditingService(f.db, f.projects, f.assets.media, () => {});
    editor.save({
      ...editor.get(f.video.id).document,
      subtitles: [{ id: 's1', startUs: 0, endUs: 600000, text: 'Hello there' }],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();

      const subtitleBlocks = page.locator('.edit-timeline-clip.subtitle');
      await expect(page.locator('[data-subtitle-track]')).toHaveText('字幕');
      await expect(subtitleBlocks).toHaveCount(1);
      await expect(subtitleBlocks.first()).toContainText('Hello there');
      // 播放头在 0 秒，监视器叠加这一条字幕。
      await expect(page.locator('.edit-program-subtitle')).toHaveText('Hello there');

      await subtitleBlocks.first().click();
      const text = page.getByLabel('字幕文字');
      await text.fill('Good morning!');
      await text.blur();
      await expect(subtitleBlocks.first()).toContainText('Good morning!');
      await expect(page.locator('.edit-program-subtitle')).toHaveText('Good morning!');
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');
      // 字幕 0.6 秒内两个词：每秒 3.3 词，提示偏快；拉长到 1 秒后不再偏快。
      const pace = page.locator('.subtitle-pace');
      await expect(pace).toContainText('2 词');
      await expect(pace).toContainText('偏快');
      const length = page.getByLabel('字幕显示时长（秒）');
      await length.fill('1');
      await length.press('Enter');
      await expect(page.getByLabel('字幕结束时间（秒）')).toHaveValue('1.00');
      await expect(pace).not.toContainText('偏快');
      await page.getByRole('button', { name: '撤销剪辑' }).click();

      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(subtitleBlocks.first()).toContainText('Hello there');

      await page.getByRole('button', { name: '自动生成字幕' }).click();
      await expect(page.getByRole('alert')).toContainText('还没有字幕识别模型');
      await expect(subtitleBlocks).toHaveCount(1);

      await subtitleBlocks.first().click({ button: 'right', position: { x: 6, y: 20 } });
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      await expect(subtitleBlocks).toHaveCount(0);
      await expect(page.locator('.edit-program-subtitle')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
    }
  }));

// 真实识别需要本地 whisper 模型；设置 MK_STUDIO_TEST_WHISPER_MODEL 时才运行。
const modelPath = process.env.MK_STUDIO_TEST_WHISPER_MODEL;

test('自动生成字幕：用 whisper 识别 V1 片段的台词，铺到字幕轨上', async () => {
  test.skip(!modelPath, '未设置 MK_STUDIO_TEST_WHISPER_MODEL');
  await withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const speech = join(f.root, 'speech.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=160x90:r=24:d=4',
      '-f',
      'lavfi',
      '-i',
      "flite=text='Could you go to the store please':voice=slt",
      '-filter_complex',
      '[1:a]adelay=500:all=1,apad[a]',
      '-map',
      '0:v',
      '-map',
      '[a]',
      '-t',
      '4',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      speech,
    ]);
    await adoptVideo(f, speech, 4000000);
    f.db.put('preference', 'subtitle-model', { path: modelPath });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('button', { name: '自动生成字幕' }).click();
      const subtitleBlocks = page.locator('.edit-timeline-clip.subtitle');
      await expect(subtitleBlocks.first()).toContainText(/could you go to the/i, {
        timeout: 60000,
      });
      await expect(page.getByText(/已生成 \d+ 条字幕/)).toBeVisible();
      await expect(page.locator('.workbench-heading')).toContainText('有未保存修改');
    } finally {
      await app.close();
    }
  });
});

test('语音识别 API：单语和双语字幕生成、切换第二行语言和保存', async () =>
  withContinuousFixture(async (f) => {
    test.setTimeout(120000);
    const requests: string[] = [];
    const translationPrompts: string[] = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/chat/completions') {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        const prompt = body.messages.at(-1).content;
        translationPrompts.push(prompt);
        const text = prompt.includes('（ja）') ? 'はじめまして。' : '很高兴认识你。';
        const content = JSON.stringify([{ id: 1, text }]);
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
        return;
      }
      requests.push(`${req.url} ${Buffer.concat(chunks).toString('latin1').includes('speech-v1')}`);
      res.end(
        JSON.stringify({
          text: 'Nice to meet you.',
          segments: [{ start: 0.1, end: 0.8, text: ' Nice to meet you.' }],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    // API 测试也使用实际语音；纯音调应被人声检测过滤，不能再充当台词音频。
    const speech = join(f.root, 'api-speech.mp4');
    await runMediaTool(resolveToolPath('ffmpeg'), [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=160x90:r=24:d=1',
      '-f',
      'lavfi',
      '-i',
      "flite=text='Nice to meet you':voice=slt",
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      speech,
    ]);
    await adoptVideo(f, speech, 1000000);
    f.db.put('provider', 'speech', {
      name: '语音服务',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiType: 'chat-completions',
      apiKey: '',
      headers: [],
      enabled: true,
      models: [{ id: 'listener', name: '听写', model: 'speech-v1', timeoutMs: 30000 }],
    });
    f.db.put('provider', 'text', {
      name: '字幕翻译服务',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiType: 'chat-completions',
      apiKey: '',
      headers: [],
      enabled: true,
      models: [{ id: 'translator', name: '译文', model: 'text-v1', timeoutMs: 30000 }],
    });
    const app = await launchDesktop(f.root);
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page
        .getByRole('region', { name: 'LLM 提供商：语音服务' })
        .getByRole('button', { name: '编辑', exact: true })
        .click();
      const editor = page.getByRole('dialog');
      await editor.getByRole('checkbox', { name: '语音识别模型' }).check();
      await editor.getByRole('checkbox', { name: '文本模型' }).uncheck();
      await editor.getByRole('button', { name: '保存提供商', exact: true }).click();
      await expect(page.getByText('语音识别', { exact: true })).toBeVisible();

      await page.getByRole('tab', { name: '字幕识别' }).click();
      await page.getByRole('combobox', { name: '识别方式' }).click();
      await page.getByRole('option', { name: 'LLM 提供商的语音识别模型' }).click();
      await expect(page.getByRole('combobox', { name: '语音识别模型' })).toHaveAttribute(
        'data-value',
        'speech::listener',
      );
      const padding = page.getByLabel('字幕提前 / 延后（毫秒）');
      await expect(padding).toHaveValue('200');
      await padding.fill('350');
      await padding.press('Enter');
      await expect(page.getByText('字幕提前 / 延后时间已保存，重新生成字幕后生效。')).toBeVisible();
      await page.getByRole('tab', { name: '存储' }).click();
      await page.getByRole('tab', { name: '字幕识别' }).click();
      await expect(page.getByLabel('字幕提前 / 延后（毫秒）')).toHaveValue('350');

      await page.getByRole('button', { name: '成片剪辑', exact: true }).click();
      await page.getByRole('button', { name: '自动生成字幕' }).click();
      const dialog = page.getByRole('dialog', { name: '双语字幕' });
      await expect(dialog).toHaveCount(0);
      const subtitleBlocks = page.locator('.edit-timeline-clip.subtitle');
      await expect(subtitleBlocks).toHaveCount(1);
      await expect(subtitleBlocks.first()).toContainText('Nice to meet you.');
      expect(requests).toEqual(['/v1/audio/transcriptions true']);
      expect(translationPrompts).toEqual([]);

      const moreSubtitles = page.getByRole('button', { name: '更多字幕选项' });
      await moreSubtitles.click();
      await expect(dialog).toHaveCount(0);
      await page.getByRole('menuitem', { name: '双语字幕' }).click();
      const secondLanguage = dialog.getByRole('combobox', { name: '第二行语言' });
      await expect(secondLanguage).toHaveAttribute('data-value', 'zh-Hans');
      await dialog.getByRole('button', { name: '替换并生成' }).click();
      const preview = page.locator('.edit-program-subtitle-box');
      await expect(page.locator('[data-subtitle-track]')).toHaveText(['原文', '译文']);
      await expect(preview).toHaveText(['Nice to meet you.', '很高兴认识你。']);
      expect(translationPrompts[0]).toContain('简体中文（zh-Hans）');

      await moreSubtitles.click();
      await page.getByRole('menuitem', { name: '双语字幕' }).click();
      await secondLanguage.click();
      await expect(page.getByRole('option', { name: '英语', exact: true })).toBeVisible();
      await page.getByRole('option', { name: '日语' }).click();
      await dialog.getByRole('button', { name: '替换并生成' }).click();
      await expect(preview).toHaveText(['Nice to meet you.', 'はじめまして。']);
      expect(translationPrompts[1]).toContain('日语（ja）');
      expect(requests).toHaveLength(1);
      await subtitleBlocks.filter({ hasText: 'はじめまして。' }).click();
      const translation = page.getByLabel('字幕译文（日语）');
      await translation.fill('こんにちは。');
      await translation.press('Enter');
      await expect(preview).toHaveText(['Nice to meet you.', 'こんにちは。']);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(preview).toHaveText(['Nice to meet you.', 'はじめまして。']);
      await expect(page.getByRole('radio', { name: '本轨默认' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await page.getByRole('radio', { name: '黄色文字' }).click();
      await page.getByRole('radio', { name: '黑色背景' }).click();
      await expect(preview.first()).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(preview.last()).toHaveCSS('color', 'rgb(255, 225, 77)');
      await expect(preview.first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(preview.last()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0.6)');
      const boxes = await preview.evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().toJSON()),
      );
      expect(boxes[0].bottom).toBeLessThanOrEqual(boxes[1].top + 1);
      const startField = page.getByLabel('字幕开始时间（秒）');
      const originalBlock = subtitleBlocks.filter({ hasText: 'Nice to meet you.' });
      const translatedBlock = subtitleBlocks.filter({ hasText: 'はじめまして。' });
      // 点击字幕后的播放头正盖在块中心，从文字区左侧按下，避免拖到播放头。
      await translatedBlock.hover({ position: { x: 18, y: 12 } });
      const originalBounds = await originalBlock.boundingBox();
      const translatedBounds = (await translatedBlock.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(
        translatedBounds.x + 18 + translatedBounds.width / 3,
        translatedBounds.y + 12,
        { steps: 3 },
      );
      await page.mouse.up();
      await expect.poll(async () => Number(await startField.inputValue())).toBeGreaterThan(0);
      expect(await originalBlock.boundingBox()).toEqual(originalBounds);
      await startField.fill('0.20');
      await startField.press('Enter');
      await page.getByRole('button', { name: '保存剪辑' }).click();
      await expect(page.getByRole('button', { name: '保存剪辑' })).toBeDisabled();
      const saved = await page.evaluate(async (videoId) => {
        const response = await window.studio.editing.get({ videoId });
        if (!response.ok) throw new Error(response.error.message);
        return response.value.document;
      }, f.video.id);
      expect(saved.subtitles).toHaveLength(2);
      expect(saved.subtitles?.find((cue) => !cue.track)).toMatchObject({
        text: 'Nice to meet you.',
        startUs: 0,
      });
      expect(saved.subtitles?.find((cue) => cue.track === 'translation')).toMatchObject({
        text: 'はじめまして。',
        startUs: 200000,
      });
      expect(saved.translationTrack).toMatchObject({
        language: 'ja',
        style: { color: '#FFE14D', background: '#000000' },
      });
      await page.getByRole('button', { name: '删除字幕', exact: true }).click();
      await expect(subtitleBlocks).toHaveText(['Nice to meet you.']);
      await expect(page.locator('[data-subtitle-track]')).toHaveCount(2);
      await page.getByRole('button', { name: '撤销剪辑' }).click();
      await expect(subtitleBlocks).toHaveCount(2);
      await page.getByRole('button', { name: '重做剪辑' }).click();
      await moreSubtitles.click();
      await page.getByRole('menuitem', { name: '手动添加译文' }).click();
      await expect(translation).toBeFocused();
      await expect(subtitleBlocks).toHaveText(['Nice to meet you.', '新字幕']);
      await page.getByRole('button', { name: '自动生成字幕', exact: true }).click();
      await expect(preview).toHaveText(['Nice to meet you.']);
      await expect(page.locator('[data-subtitle-track]')).toHaveText(['字幕']);
      expect(translationPrompts).toHaveLength(2);
    } finally {
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }));
