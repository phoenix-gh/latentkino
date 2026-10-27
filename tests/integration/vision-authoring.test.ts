import { test, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { openDatabase } from '../../src/storage/database';
import { ProjectService } from '../../src/features/projects/service';
import { SettingsService } from '../../src/features/settings/service';
import { AssetService } from '../../src/features/assets/service';
import { AuthoringService } from '../../src/features/authoring/service';
import { LlmClient } from '../../src/features/authoring/llm-client';
import { PromptAdapterService } from '../../src/features/prompts/adapter-service';
import { BUILTIN_ADAPTER_IDS } from '../../src/shared/prompt-adapter';
import { CapturedLlmLogs } from '../helpers/llm-log';
import { runMediaTool, resolveToolPath } from '../../src/features/media/process';
import type { Mode } from '../../src/shared/domain';
test('H3 sends real frame bytes in its existing user message, with mode-specific ordering and matching logs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-vision-')),
    db = openDatabase(join(root, 'db.sqlite')),
    requests: any[] = [];
  let rejectImages = false;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push(JSON.parse(raw));
    res.setHeader('Content-Type', 'application/json');
    res.statusCode = rejectImages ? 400 : 200;
    res.end(
      JSON.stringify(
        rejectImages
          ? { error: { message: 'model does not support image inputs' } }
          : {
              choices: [
                { message: { content: JSON.stringify({ zh: '图像提示词', en: 'image prompt' }) } },
              ],
            },
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const projects = new ProjectService(db),
      settings = new SettingsService(db, root, { get: () => '', set: () => {} }),
      assets = new AssetService(db, join(root, 'media')),
      logs = new CapturedLlmLogs(),
      p = projects.create({ name: 'P' }),
      v = projects.createVideo({ projectId: p.id, title: 'V', brief: 'whole video' });
    settings.saveProvider({
      name: 'vision',
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1`,
      headers: [],
      enabled: true,
      models: [{ id: 'm', name: 'm', model: 'mock', timeoutMs: 10000 }],
    });
    const refs = [],
      urls = [];
    for (const [index, color] of ['red', 'blue'].entries()) {
      const path = join(root, color + '.png');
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
    const author = new AuthoringService(db, projects, settings, new LlmClient(logs));
    const adapters = new PromptAdapterService(db);
    const copy = adapters.create({
      sourceVersionId: BUILTIN_ADAPTER_IDS.genericVideo + ':v1',
      name: '看图',
    });
    const rewrite = {
      systemPrompt: 'my system',
      taskPrompt: 'my task {{generation_mode}} | {{source_description}} | {{video_brief}}',
    };
    const adapterVersionId = adapters
      .saveVersion({
        adapterId: copy.id,
        expectedRevision: copy.revision,
        rewrites: Object.fromEntries(copy.modes.map((mode) => [mode, rewrite])),
      })
      .versions.at(-1)!.id;
    const adapt = (segmentId: string) =>
      author.generatePrompts({ videoId: v.id, segmentId, step: 'adapt', adapterVersionId });
    const video = db.require<any>('video', v.id);
    db.put('video', v.id, { ...video, stageStates: { assets: 'confirmed' } }, video.revision);
    author.save({ videoId: v.id, stage: 'plan', content: [] });
    for (const mode of ['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference'] as Mode[]) {
      let s = projects.workspace(v.id).segments[0];
      s = projects.saveSegment({
        ...s,
        generationMode: mode,
        description: 'shot',
        references: [refs[1], refs[0]],
      });
      await adapt(s.id);
      const messages = requests.at(-1).messages;
      expect(messages).toHaveLength(2);
      expect(messages[0]).toEqual({ role: 'system', content: 'my system' });
      if (mode === 'T2VA') {
        expect(messages[1].content).toBe('my task T2VA | shot | whole video');
      } else {
        expect(messages[1].content[0]).toEqual({
          type: 'text',
          text: 'my task ' + mode + ' | shot | whole video',
        });
        const actual = messages[1].content.slice(1).map((part: any) => part.image_url.url);
        expect(actual).toEqual(
          mode === 'I2VA'
            ? [urls[0]]
            : mode === 'L2VA'
              ? [urls[1]]
              : mode === 'FL2VA'
                ? urls
                : [urls[1], urls[0]],
        );
      }
      const entry = logs.list().items.find((item) => item.context.mode === mode)!;
      expect(logs.get(entry.id).request.messages).toEqual(messages);
    }
    let s = projects.workspace(v.id).segments[0];
    s = projects.saveSegment({ ...s, generationMode: 'I2VA' });
    const before = requests.length;
    rejectImages = true;
    await expect(adapt(s.id)).rejects.toMatchObject({
      code: 'LLM_REQUEST_FAILED',
    });
    expect(requests).toHaveLength(before + 1);
    rejectImages = false;
    const version = db.require<any>('asset_version', refs[0].assetVersionId);
    unlinkSync(assets.media.resolve(version.fileId));
    const unchanged = projects.workspace(v.id).segments[0];
    await expect(adapt(s.id)).rejects.toMatchObject({
      code: 'MISSING_INPUT',
    });
    expect(requests).toHaveLength(before + 1);
    expect(projects.workspace(v.id).segments[0]).toEqual(unchanged);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
