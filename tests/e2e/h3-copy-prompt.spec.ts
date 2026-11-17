import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchDesktop, closeDesktop } from './helpers/desktop';
import { DEFAULT_H3_INPUT } from '../../src/features/h3-tool/types';

test('generate menu copies the current plain prompt without submitting a job', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'mk-copy-prompt-'));
  const app = await launchDesktop(directory);
  try {
    const page = await app.firstWindow();
    await page.evaluate((defaults) => {
      localStorage.setItem(
        'h3-video-archive-v1',
        JSON.stringify({
          input: {
            ...defaults,
            archiveId: crypto.randomUUID(),
            autoRewrite: true,
            prompt: '雨夜追逐',
            shots: [
              { id: 'one', start: 0, end: 2, text: '人物奔跑', enabled: true },
              { id: 'two', start: 2, end: 3, text: '此镜头不复制', enabled: false },
              { id: 'three', start: 3, end: 5, text: '转身望向街口', enabled: true },
            ],
          },
        }),
      );
    }, DEFAULT_H3_INPUT);
    await page.reload();
    await page.getByRole('tab', { name: '工具箱', exact: true }).click();
    await expect(page.getByRole('button', { name: '生成视频', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '更多视频生成操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '复制通用提示词', exact: true }).click();
    await expect(page.getByText('已复制通用提示词', { exact: true })).toBeVisible();
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(copied).toContain('雨夜追逐');
    expect(copied).toContain('人物奔跑');
    expect(copied).toContain('转身望向街口');
    expect(copied).toContain('镜头时间线');
    expect(copied).not.toContain('此镜头不复制');
    expect(copied).not.toContain('integrated_multimodal_description');
    const history = await page.evaluate(() =>
      window.studio.h3Tool.list({ kind: 'h3-video', offset: 0, limit: 20 }),
    );
    expect(history).toMatchObject({ ok: true, value: { total: 0 } });
  } finally {
    await closeDesktop(app);
    rmSync(directory, { recursive: true, force: true });
  }
});
