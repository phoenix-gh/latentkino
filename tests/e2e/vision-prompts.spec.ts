import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AssetService } from '../../src/features/assets/service';
import { PromptTemplateService } from '../../src/features/prompts/service';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
for (const apiType of ['chat-completions', 'responses'] as const)
  test(`${apiType}: frame prompting sends the actual two images and displays both in Log without adding messages`, async () => {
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
      templates = new PromptTemplateService(db),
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
    templates.save({
      key: 'h3:FL2VA',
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
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1;
    });
    try {
      const page = await app.firstWindow();
      await page.getByRole('button', { name: '生成方案', exact: true }).click();
      await page.getByRole('button', { name: '编写当前提示词', exact: true }).click();
      await expect(page.getByLabel('最终提示词 · English')).toHaveValue('I can see both frames.');
      expect(requests).toHaveLength(1);
      if (apiType === 'responses') {
        expect(requests[0].input).toEqual([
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
        expect(requests[0].messages).toHaveLength(2);
        expect(requests[0].messages[0]).toEqual({ role: 'system', content: 'exact system' });
        expect(requests[0].messages[1].content).toEqual([
          { type: 'text', text: 'exact task FL2VA' },
          ...urls.map((url) => ({ type: 'image_url', image_url: { url } })),
        ]);
      }
      await page.getByRole('button', { name: 'Log', exact: true }).click();
      await expect(page.getByLabel('本次请求图片').locator('img')).toHaveCount(2);
      await expect
        .poll(() =>
          page
            .getByAltText('请求图片 1', { exact: true })
            .evaluate((image: HTMLImageElement) => image.naturalWidth),
        )
        .toBe(64);
      await expect(page.getByAltText('请求图片 2', { exact: true })).toHaveAttribute(
        'src',
        urls[1],
      );
      const logged = JSON.parse(await page.getByLabel('实际请求 JSON').inputValue());
      expect(apiType === 'responses' ? logged.input : logged.messages).toEqual(
        apiType === 'responses' ? requests[0].input : requests[0].messages,
      );
      await expect(page.getByRole('button', { name: '复制英文提示词', exact: true })).toBeVisible();
      await page.getByRole('button', { name: '关闭LLM 请求日志' }).click();
      await page.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(page.getByRole('button', { name: '保存修改', exact: true })).toBeEnabled();
    } finally {
      await app
        .evaluate(({ dialog }) => {
          dialog.showMessageBoxSync = () => 1;
        })
        .catch(() => {});
      await app.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(data, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
