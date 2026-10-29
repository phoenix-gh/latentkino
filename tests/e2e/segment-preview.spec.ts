import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { MediaStore } from '../../src/storage/media-store';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
test('the video tab plays the adopted result by default and switches between versions', async () => {
  test.setTimeout(60000);
  const data = mkdtempSync(join(tmpdir(), 'mk-card-preview-')),
    db = openDatabase(join(data, 'studio.sqlite')),
    ps = new ProjectService(db),
    p = ps.create({ name: 'preview' }),
    v = ps.createVideo({ projectId: p.id, title: 'preview video' }),
    s = ps.workspace(v.id).segments[0],
    store = new MediaStore(db, join(data, 'media'));
  const fixture = join(data, 'fixture.mp4');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=green:s=320x180:r=24',
    '-t',
    '0.5',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    fixture,
  ]);
  const file = await store.importFile(fixture),
    other = await store.importFile(fixture);
  // 旧版直接规划的两个段落：打开分镜时自动挂接为两个分镜段。
  db.put(
    'segment',
    s.id,
    { ...s, title: '采用段落', description: 'original draft', adoptedResultId: 'adopted' },
    s.revision,
  );
  const secondShot = ps.newShot(v.id, 1, '第二段');
  db.put(
    'segment',
    'second',
    {
      ...s,
      id: 'second',
      shotId: secondShot.id,
      order: 1,
      title: '未采用段落',
      description: '第二段',
    },
    0,
    v.id,
  );
  for (const [id, segmentId, fileId] of [
    ['adopted', s.id, file.id],
    ['latest', s.id, other.id],
    ['unadopted', 'second', other.id],
  ])
    db.put('result', id, { projectId: p.id, videoId: v.id, segmentId, jobId: 'job', fileId });
  db.close();
  const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([k, v]) => k !== 'ELECTRON_RUN_AS_NODE' && v !== undefined,
      ),
    ) as Record<string, string>,
    app = await electron.launch({
      ...(process.env.MK_STUDIO_TEST_EXE
        ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
        : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
      env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
    });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
    const assertAligned = async () => {
      const tops = await page
        .locator('.board-rail, .board-content, .board-production')
        .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
      const bottoms = await page
        .locator('.board-layout, .board-rail, .board-content, .board-production')
        .evaluateAll((elements) =>
          elements.map((element) => element.getBoundingClientRect().bottom),
        );
      expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThan(1);
    };
    await assertAligned();
    const assertPromptFillsPanel = async (selector: string) => {
      const offsets = await page.locator('.board-production').evaluate((panel, promptSelector) => {
        const prompt = panel.querySelector(promptSelector)!;
        const textarea = prompt.querySelector('.board-prompt-editor')!;
        const style = getComputedStyle(panel);
        return {
          bottom: panel.getBoundingClientRect().bottom - prompt.getBoundingClientRect().bottom,
          padding: parseFloat(style.paddingBottom),
          textareaHeight: textarea.getBoundingClientRect().height,
          minimum: parseFloat(getComputedStyle(textarea).minHeight),
        };
      }, selector);
      expect(Math.abs(offsets.bottom - offsets.padding - 1)).toBeLessThan(1);
      expect(offsets.textareaHeight).toBeGreaterThan(offsets.minimum);
      await expect(page.locator(selector).getByRole('textbox')).toHaveAttribute(
        'contenteditable',
        'true',
      );
      await expect(page.locator(selector).getByRole('textbox')).toHaveAttribute(
        'spellcheck',
        'false',
      );
    };
    await assertPromptFillsPanel('.board-video-prompt');
    const videoPrompt = page.getByLabel('最终提示词 · English');
    const originalPrompt = await videoPrompt.textContent();
    const highlightedPrompt =
      'integrated_multimodal_description: [Shot 1] <Picture 1> <d>[English] Hello</d> (S1)\noverall_soundscape: wind\nnon_diegetic_music: piano';
    await videoPrompt.fill(highlightedPrompt);
    await expect(videoPrompt).toHaveText(highlightedPrompt);
    await expect(page.locator('.board-video-prompt .board-prompt-token')).toHaveText([
      'integrated_multimodal_description',
      '[Shot 1]',
      '<Picture 1>',
      '<d>',
      '[English]',
      '</d>',
      '(S1)',
      'overall_soundscape',
      'non_diegetic_music',
    ]);
    const colors = await page
      .locator('.board-video-prompt .board-prompt-token')
      .evaluateAll((elements) =>
        elements.slice(0, 5).map((element) => getComputedStyle(element).color),
      );
    expect(new Set(colors).size).toBeGreaterThanOrEqual(4);
    await videoPrompt.locator('.is-shot').evaluate((element) => {
      const selection = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(element);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('[Shot 1]');
    await page.keyboard.insertText('[Shot 2]');
    await expect(videoPrompt).toHaveText(highlightedPrompt.replace('[Shot 1]', '[Shot 2]'));
    await page.getByRole('tab', { name: /^中文/ }).click();
    await page.getByRole('tab', { name: /^English/ }).click();
    await expect(videoPrompt).toHaveText(highlightedPrompt.replace('[Shot 1]', '[Shot 2]'));
    await videoPrompt.fill(originalPrompt ?? '');
    const promptBox = page.locator('.board-video-prompt');
    await expect(promptBox.getByRole('button', { name: '编写最终提示词' })).toBeVisible();
    await expect(promptBox.getByRole('button', { name: '翻译' })).toBeVisible();
    await expect(promptBox.getByRole('button', { name: /生成本段/ })).toBeVisible();
    await expect(
      page.locator('.board-video-source, .board-video-hint, .board-video-adapter'),
    ).toHaveCount(0);
    await page.getByRole('tab', { name: /分镜图/ }).click();
    await assertAligned();
    await assertPromptFillsPanel('.board-image-prompt');
    const imagePrompt = page.getByLabel('中文图片提示词');
    await imagePrompt.fill('[镜头 1] <Picture 1> ' + '分镜画面内容。'.repeat(500));
    await expect(page.locator('.board-image-prompt .board-prompt-token')).toHaveCount(2);
    expect(
      await page
        .locator('.board-image-prompt .tiptap')
        .evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(true);
    await expect(page.locator('.board-image-prompt .board-prompt-highlight')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '生成分镜图' })).toBeVisible();
    await page.getByRole('tab', { name: /视频/ }).click();
    await page.getByRole('button', { name: '收起制作栏' }).click();
    await assertAligned();
    await page.getByRole('button', { name: '展开制作栏' }).click();
    await assertAligned();
    const player = page.getByLabel('分镜段视频预览');
    await expect(player).toHaveAttribute('src', `studio-media://media/${file.id}`);
    await expect
      .poll(() => player.evaluate((video: HTMLVideoElement) => video.videoWidth))
      .toBe(320);
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toHaveCount(0);
    // 未保存的分镜段修改在切换视频版本时保留。
    const description = page.getByRole('textbox', { name: '画面描述', exact: true });
    await description.fill('unsaved text');
    const versions = page.getByRole('button', { name: /^预览视频版本/ });
    await expect(versions).toHaveCount(2);
    const unadoptedVersion = versions.filter({ hasNot: page.getByLabel('已采用') });
    await unadoptedVersion.click();
    await expect(player).toHaveAttribute('src', `studio-media://media/${other.id}`);
    await expect(page.getByRole('button', { name: '采用此版本', exact: true })).toBeVisible();
    await expect(description).toHaveText('unsaved text');
    await page.getByRole('button', { name: '编辑分镜 2：未采用段落', exact: true }).click();
    await expect(player).toHaveAttribute('src', `studio-media://media/${other.id}`);
    await expect(page.getByRole('tab', { name: /视频.*待采用/ })).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 900 });
    const contentBox = await page.locator('.board-content').boundingBox();
    const productionBox = await page.locator('.board-production').boundingBox();
    expect(contentBox).not.toBeNull();
    expect(productionBox).not.toBeNull();
    expect(productionBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height);
  } finally {
    await closeDesktop(app);
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
