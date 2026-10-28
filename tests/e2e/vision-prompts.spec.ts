import { closeDesktop } from './helpers/desktop';
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { PromptOverrideService } from '../../src/features/prompts/overrides';
import { SettingsService } from '../../src/features/settings/service';
import { AssetService } from '../../src/features/assets/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { LlmLogEntry } from '../../src/shared/llm-log';

function isLlmLogEntry(value: unknown): value is LlmLogEntry {
  return (
    value !== null &&
    typeof value === 'object' &&
    'id' in value &&
    'request' in value &&
    'status' in value
  );
}

for (const apiType of ['chat-completions', 'responses'] as const)
  test(`${apiType}: frame prompting logs both actual images in Console without adding messages`, async () => {
    test.setTimeout(60000);
    const data = mkdtempSync(join(tmpdir(), 'mk-vision-ui-')),
      requests: any[] = [],
      server = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        requests.push(JSON.parse(raw));
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            apiType === 'responses'
              ? {
                  status: 'completed',
                  output: [
                    {
                      type: 'message',
                      content: [
                        {
                          type: 'output_text',
                          text: JSON.stringify({ zh: '看图结果', en: 'I can see both frames.' }),
                        },
                      ],
                    },
                  ],
                }
              : {
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({ zh: '看图结果', en: 'I can see both frames.' }),
                      },
                    },
                  ],
                },
          ),
        );
      });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const db = openDatabase(join(data, 'studio.sqlite')),
      ps = new ProjectService(db),
      assets = new AssetService(db, join(data, 'media')),
      settings = new SettingsService(db, join(data, 'media'), { get: () => '', set: () => {} }),
      p = ps.create({ name: 'Vision' }),
      v = ps.createVideo({ projectId: p.id, title: 'Frames' }),
      s = ps.workspace(v.id).segments[0],
      refs = [],
      urls = [];
    for (const [index, color] of ['red', 'blue'].entries()) {
      const path = join(data, color + '.png');
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=${color}:s=64x64`,
        '-frames:v',
        '1',
        path,
      ]);
      const asset = assets.create({
          projectId: p.id,
          type: 'frame',
          name: color,
          description: color,
        }),
        version = await assets.addVersion(asset.id, path);
      refs.push({
        assetVersionId: version.id,
        role: index === 0 ? 'first_frame' : 'last_frame',
        slot: index,
      });
      urls.push('data:image/png;base64,' + readFileSync(path).toString('base64'));
    }
    settings.saveProvider({
      apiType,
      name: 'mock vision',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'vision', model: 'mock', timeoutMs: 10000 }],
    });
    // 没有视频工作流时使用“通用视频”写法；自定义它的改写模板（ADR-0003）。
    new PromptOverrideService(db).save({
      path: 'adapters/generic-video/rewrite.md',
      systemPrompt: 'exact system',
      taskPrompt: 'exact task {{generation_mode}}',
      expectedRevision: 0,
    });
    db.put('video', v.id, { ...v, stageStates: { assets: 'confirmed' } }, v.revision);
    db.put(
      'segment',
      s.id,
      { ...s, generationMode: 'FL2VA', description: '镜头描述', references: [refs[1], refs[0]] },
      s.revision,
    );
    db.put(
      'stage',
      'plan',
      { videoId: v.id, stage: 'plan', content: [], status: 'pending_confirmation' },
      0,
      v.id,
    );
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
      const consoleValues: Promise<unknown[]>[] = [];
      page.on('console', (message) => {
        consoleValues.push(Promise.all(message.args().map((argument) => argument.jsonValue())));
      });
      const capturedEntries = async () =>
        (await Promise.all(consoleValues)).flat().filter(isLlmLogEntry);
      await page.getByRole('button', { name: '分镜与生成', exact: true }).click();
      // 编写连续两步：写中文描述，再按自定义的“通用视频”写法改写。
      await page.getByRole('button', { name: '编写最终提示词', exact: true }).click();
      await expect(page.getByLabel('最终提示词 · English')).toHaveValue('I can see both frames.');
      await page.getByRole('button', { name: /中间描述/ }).click();
      await expect(page.getByLabel('中文描述', { exact: true })).not.toHaveValue('');
      expect(requests).toHaveLength(2);
      const adaptRequest = requests[1];
      if (apiType === 'responses') {
        expect(adaptRequest.input).toEqual([
          { role: 'system', content: [{ type: 'input_text', text: 'exact system' }] },
          {
            role: 'user',
            content: [
              { type: 'input_text', text: 'exact task FL2VA' },
              ...urls.map((image_url) => ({ type: 'input_image', image_url })),
            ],
          },
        ]);
      } else {
        expect(adaptRequest.messages).toHaveLength(2);
        expect(adaptRequest.messages[0]).toEqual({ role: 'system', content: 'exact system' });
        expect(adaptRequest.messages[1].content).toEqual([
          { type: 'text', text: 'exact task FL2VA' },
          ...urls.map((url) => ({ type: 'image_url', image_url: { url } })),
        ]);
      }
      await expect
        .poll(async () => (await capturedEntries()).map((entry) => entry.status))
        .toEqual(['pending', 'succeeded', 'pending', 'succeeded']);
      const entries = (await capturedEntries()).slice(2);
      expect(entries[0].id).toBe(entries[1].id);
      expect(entries[1].httpStatus).toBe(200);
      expect(entries[0].request).toEqual(adaptRequest);
      expect(entries[1].request).toEqual(adaptRequest);
      // 完整日志保留真实图片数据；正文输出不再依赖已移除的日志预览面板。
      for (const imageUrl of urls) {
        expect(JSON.stringify(entries[1].request)).toContain(imageUrl);
        const image = Buffer.from(imageUrl.split(',')[1], 'base64');
        expect(image.readUInt32BE(16)).toBe(64);
        expect(image.readUInt32BE(20)).toBe(64);
      }
      await expect(page.getByRole('button', { name: 'Log', exact: true })).toHaveCount(0);
      // 编写结果已由服务保存，没有未保存修改。
      await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeDisabled();
    } finally {
      await closeDesktop(app);
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
