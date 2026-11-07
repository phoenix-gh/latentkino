import { expect, test } from '@playwright/test';
import { createServer, type ServerResponse } from 'node:http';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { launchDesktop } from './helpers/desktop';
import { SettingsService } from '../../src/features/settings/service';
import { AuthoringService } from '../../src/features/authoring/service';

const chunk = (content: string) =>
  `data: ${JSON.stringify({
    id: 'c',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'm',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;

test('生成脚本时边写边显示，可以取消；取消后脚本保持原样，再次生成完成后保存', async () => {
  test.setTimeout(120000);
  // 模拟慢慢吐字的模型：先写出半句，剩下的由测试决定何时结束。
  const streams: ServerResponse[] = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(chunk('第一幕：Lily 决定'));
      streams.push(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await withContinuousFixture(async (fixture) => {
      fixture.db.put(
        'video',
        fixture.video.id,
        { ...fixture.video, productionMode: 'storyboard', brief: 'Lily 给妈妈做生日蛋糕' },
        fixture.video.revision,
      );
      const settings = new SettingsService(fixture.db, fixture.root, {
        get: () => '',
        set: () => {},
      });
      settings.saveProvider({
        name: 'mock',
        baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
        headers: [],
        enabled: true,
        models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 60000 }],
      });
      new AuthoringService(fixture.db, fixture.projects, settings, {} as any).save({
        videoId: fixture.video.id,
        stage: 'script',
        content: '旧脚本',
      });
      const app = await launchDesktop(fixture.root);
      try {
        const page = await app.firstWindow();
        await page.setViewportSize({ width: 1920, height: 1100 });
        const script = page.getByLabel('故事脚本', { exact: true });
        await expect(script).toHaveValue('旧脚本');

        await page.getByRole('button', { name: 'LLM 生成', exact: true }).click();
        await expect(script).toHaveValue('第一幕：Lily 决定');
        await expect(script).toHaveAttribute('readonly', '');
        await page.getByRole('button', { name: '取消生成', exact: true }).click();
        await expect(script).toHaveValue('旧脚本');
        await expect(page.getByText('已取消生成，脚本保持原样。')).toBeVisible();
        await expect(page.getByRole('button', { name: 'LLM 生成', exact: true })).toBeEnabled();

        await page.getByRole('button', { name: 'LLM 生成', exact: true }).click();
        await expect(script).toHaveValue('第一幕：Lily 决定');
        // 新文字追加在原元素末尾：不重建元素，也不整段重设 value。
        // 在这个元素上统计 value 被赋值的次数，追加只走 setRangeText，次数应保持为 0。
        await script.evaluate((element) => {
          const textarea = element as HTMLTextAreaElement & { __valueSets?: number };
          const descriptor = Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype,
            'value',
          )!;
          textarea.__valueSets = 0;
          Object.defineProperty(textarea, 'value', {
            configurable: true,
            get() {
              return descriptor.get!.call(this);
            },
            set(next: string) {
              textarea.__valueSets! += 1;
              descriptor.set!.call(this, next);
            },
          });
        });
        const valueSets = () => script.evaluate((element) => (element as any).__valueSets);
        const second = streams.at(-1)!;
        second.write(chunk('做蛋糕。'));
        await expect(script).toHaveValue('第一幕：Lily 决定做蛋糕。');
        expect(await valueSets()).toBe(0);

        // 停在底部时自动跟着往下滚。
        const lines = Array.from({ length: 80 }, (_, index) => `\n第 ${index + 1} 行台词`).join('');
        second.write(chunk(lines));
        await expect(script).toHaveValue(new RegExp('第 80 行台词$'));
        await expect
          .poll(() =>
            script.evaluate(
              (element) => element.scrollHeight - element.scrollTop - element.clientHeight,
            ),
          )
          .toBeLessThan(40);

        // 往上翻着看时，新文字不会把滚动位置拽走。
        await script.evaluate((element) => (element.scrollTop = 0));
        second.write(chunk('\n新的一行'));
        await expect(script).toHaveValue(new RegExp('新的一行$'));
        expect(await script.evaluate((element) => element.scrollTop)).toBe(0);
        expect(await valueSets()).toBe(0);

        second.end('data: [DONE]\n\n');
        await expect(page.getByRole('button', { name: 'LLM 生成', exact: true })).toBeVisible();
        await expect(script).not.toHaveAttribute('readonly', '');
        await expect(script).toHaveValue(
          new RegExp('^第一幕：Lily 决定做蛋糕。[\\s\\S]*新的一行$'),
        );
        expect(streams).toHaveLength(2);
      } finally {
        await app.close();
      }
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
