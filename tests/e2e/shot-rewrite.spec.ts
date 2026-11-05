/**
 * 按简述重写镜头：改了本段简述后点简述标题旁的按钮，确认后让文字模型按新简述重写镜头和环境声，
 * 结果放进镜头列表；重写中按钮变成“取消重写”，取消后镜头保持不变。
 */
import { closeDesktop } from './helpers/desktop';
import { seedStoryboard } from './helpers/storyboard';
import { AssetService } from '../../src/features/assets/service';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';

const REWRITE_MARK = '只按用户改写后的简述修改其中一个分镜段';

test('改了本段简述后按简述重写镜头，可以取消，重写结果放进镜头列表', async () => {
  test.setTimeout(90000);
  const data = mkdtempSync(join(tmpdir(), 'mk-shot-rewrite-'));
  const db = openDatabase(join(data, 'studio.sqlite'));
  const projects = new ProjectService(db);
  const project = projects.create({ name: 'rewrite' });
  const video = projects.createVideo({ projectId: project.id, title: 'rewrite video' });
  seedStoryboard(db, projects, new AssetService(db, join(data, 'media')), video.id, [
    {
      title: '门前',
      description: '女孩来到门前',
      seconds: 4,
      ambience: '屋外风声',
      shots: [
        { start: 0, end: 2, text: '女孩走近木门' },
        { start: 2, end: 4, text: '女孩抬手敲门' },
      ],
    },
  ]);
  db.close();

  const rewriteTasks: string[] = [];
  let delayNext = true;
  let abortedRequests = 0;
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    response.setHeader('Content-Type', 'application/json');
    if (request.url !== '/v1/chat/completions') {
      response.statusCode = 404;
      response.end('{}');
      return;
    }
    const system = String(body.messages[0].content);
    // 取消后应用会中止请求，连接在回复之前就断开。
    response.on('close', () => {
      if (!response.writableEnded) abortedRequests++;
    });
    if (system.includes(REWRITE_MARK)) rewriteTasks.push(String(body.messages[1].content));
    // 第一次重写故意拖住，留出时间点“取消重写”。
    if (delayNext) {
      delayNext = false;
      await new Promise((resolve) => setTimeout(resolve, 15000));
    }
    const content = JSON.stringify({
      shots: [
        { start: 0, end: 1, text: '女孩推开木门' },
        { start: 1, end: 2.5, text: '一只猫从门里窜出来' },
        { start: 2.5, end: 3.5, text: '女孩吓得往后一跳' },
      ],
      ambience: '屋里的钟滴答作响',
    });
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>;
  const app = await electron.launch({
    ...(process.env.MK_STUDIO_TEST_EXE
      ? { executablePath: process.env.MK_STUDIO_TEST_EXE, args: [] }
      : { args: [process.env.MK_STUDIO_TEST_APP ?? '.'] }),
    env: { ...env, MK_STUDIO_DATA: data, MK_STUDIO_TEST: '1' },
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.evaluate(async (url) => {
      const result = await window.studio.settings.saveProvider({
        name: '测试 LLM',
        baseUrl: url + '/v1',
        apiKey: '',
        headers: [],
        enabled: true,
        models: [{ id: 'test', name: '测试模型', model: 'mock', timeoutMs: 10000 }],
      } as never);
      if (!result.ok) throw Error(result.error.message);
    }, baseUrl);
    await page.getByRole('button', { name: '分镜与生成', exact: true }).click();

    const description = page.getByRole('textbox', { name: '本段简述', exact: true });
    await description.fill('女孩推开门，被窜出来的猫吓了一跳');
    const rewrite = page.getByRole('button', { name: '按简述重写镜头', exact: true });
    // 标题和按钮都在简述文本框里的第一行：标题靠左，按钮靠右，正文在它们下面。
    const box = await page.locator('.board-text-editor.is-description').boundingBox();
    const labelBox = await page
      .locator('.board-text-editor.is-description .board-text-label')
      .boundingBox();
    const rewriteBox = await rewrite.boundingBox();
    const textBox = await description.boundingBox();
    for (const inner of [labelBox!, rewriteBox!]) {
      expect(inner.x).toBeGreaterThan(box!.x);
      expect(inner.y).toBeGreaterThan(box!.y);
      expect(inner.x + inner.width).toBeLessThan(box!.x + box!.width);
      expect(inner.y + inner.height).toBeLessThanOrEqual(textBox!.y + 1);
    }
    expect(
      Math.abs(labelBox!.y + labelBox!.height / 2 - (rewriteBox!.y + rewriteBox!.height / 2)),
    ).toBeLessThan(2);
    expect(box!.x + box!.width - (rewriteBox!.x + rewriteBox!.width)).toBeLessThan(16);
    await page
      .locator('.board-text-field')
      .first()
      .screenshot({ path: 'docs/verification/screenshots/shot-rewrite.png' });

    // 第一次：确认后取消，镜头保持不变。
    await rewrite.click();
    const confirm = page.getByRole('alertdialog', { name: '按简述重写镜头', exact: true });
    await expect(confirm).toContainText('替换本段现有的 2 个镜头');
    await confirm.getByRole('button', { name: '重写', exact: true }).click();
    const cancel = page.getByRole('button', { name: '取消重写', exact: true });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await page
      .getByRole('alertdialog', { name: '确认操作', exact: true })
      .getByRole('button', { name: '确认', exact: true })
      .click();
    await expect(rewrite).toBeVisible();
    await expect(page.getByRole('textbox', { name: '镜头 1 画面', exact: true })).toHaveText(
      '女孩走近木门',
    );
    await expect.poll(() => abortedRequests).toBe(1);
    // 改过的简述在重写前已保存，模型拿到的是新简述。
    await expect.poll(() => rewriteTasks.length).toBe(1);
    expect(rewriteTasks[0]).toContain('女孩推开门，被窜出来的猫吓了一跳');
    expect(rewriteTasks[0]).toContain('时长：4 秒');

    // 第二次：重写完成，镜头和环境声换成新的，最后一个镜头补齐到本段时长。
    await rewrite.click();
    await confirm.getByRole('button', { name: '重写', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '镜头 1 画面', exact: true })).toHaveText(
      '女孩推开木门',
    );
    await expect(page.getByRole('textbox', { name: '镜头 3 画面', exact: true })).toHaveText(
      '女孩吓得往后一跳',
    );
    await expect(page.getByLabel('镜头 3 结束（秒）', { exact: true })).toHaveValue(/^0?4/);
    await expect(page.getByRole('textbox', { name: '环境声', exact: true })).toHaveText(
      '屋里的钟滴答作响',
    );
    await expect(description).toHaveText('女孩推开门，被窜出来的猫吓了一跳');
  } finally {
    await closeDesktop(app);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});
