import { afterEach, beforeEach, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/storage/database';
import { SubtitleModelService } from '../../src/features/editing/subtitle-model';

// whisper.cpp 模型文件以 ggml 魔数开头（小端 0x67676d6c）。
const MODEL_BYTES = Buffer.concat([Buffer.from('lmgg', 'latin1'), Buffer.alloc(200_000, 7)]);
MODEL_BYTES.writeInt32LE(51865, 4);
let dir: string;
let server: Server;
let baseUrl: string;
let failNext = false;
const openDatabases: ReturnType<typeof openDatabase>[] = [];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mk-subtitle-model-'));
  server = createServer((req, res) => {
    if (failNext) {
      failNext = false;
      res.statusCode = 503;
      res.end();
      return;
    }
    res.setHeader('Content-Length', String(MODEL_BYTES.length));
    // 分两次写出，下载中能观察到进度。
    res.write(MODEL_BYTES.subarray(0, 100_000));
    setTimeout(() => res.end(MODEL_BYTES.subarray(100_000)), 50);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterEach(async () => {
  for (const db of openDatabases.splice(0)) db.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

// API 识别的模型解析：只认 speech-provider 下的 whisper 模型，其余视为不可用。
function resolveSpeechModel(ref: { providerId: string; modelId: string }) {
  if (ref.providerId !== 'speech-provider' || ref.modelId !== 'whisper')
    throw Object.assign(new Error('模型不可用'), { code: 'SPEECH_MODEL_UNAVAILABLE' });
  return {
    provider: {
      id: 'speech-provider',
      baseUrl: 'http://127.0.0.1:1/v1',
      apiKey: '',
      headers: [],
    } as any,
    model: { id: 'whisper', name: 'Whisper', model: 'whisper-1', timeoutMs: 30000 },
  };
}

function createService(events: any[] = []) {
  const db = openDatabase(join(dir, 'studio.sqlite'));
  openDatabases.push(db);
  const service = new SubtitleModelService(db, join(dir, 'models'), (event) => events.push(event), {
    source: { url: baseUrl + '/ggml-base.bin' },
    resolveSpeechModel,
  });
  return { db, service };
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 200 && !check(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
}

test('downloads the model into the models folder and reports progress', async () => {
  const events: any[] = [];
  const { service } = createService(events);
  expect(service.status().path).toBeUndefined();
  expect(service.status().downloading).toBe(false);

  service.download();
  expect(service.status().downloading).toBe(true);
  await waitFor(() => !service.status().downloading);

  const status = service.status();
  expect(status.path).toBe(join(dir, 'models', 'ggml-base.bin'));
  expect(status.sizeBytes).toBe(MODEL_BYTES.length);
  expect(status.downloading).toBe(false);
  expect(service.requirePath()).toBe(status.path);
  // 下载中的临时文件已改名，目录里只剩模型。
  expect(readdirSync(join(dir, 'models'))).toEqual(['ggml-base.bin']);
  const progress = events.filter((event) => event.type === 'subtitles.model');
  expect(progress.some((event) => event.payload.receivedBytes > 0)).toBe(true);
  expect(progress.at(-1).payload.downloading).toBe(false);
});

test('a failed download leaves no partial file and reports the error', async () => {
  failNext = true;
  const { service } = createService();
  service.download();
  await waitFor(() => !service.status().downloading);
  expect(service.status().path).toBeUndefined();
  expect(service.status().error).toMatch(/HTTP 503/);
  expect(existsSync(join(dir, 'models', 'ggml-base.bin.part'))).toBe(false);
  expect(() => service.requirePath()).toThrow(/字幕识别模型/);
});

test('choosing a local file checks the whisper model header', async () => {
  const { service } = createService();
  const bad = join(dir, 'not-a-model.bin');
  const good = join(dir, 'ggml-small.en.bin');
  writeFileSync(bad, 'hello world');
  writeFileSync(good, MODEL_BYTES);
  await expect(service.choose({ path: bad })).rejects.toMatchObject({ code: 'INVALID_MODEL' });
  expect(service.status().path).toBeUndefined();
  await service.choose({ path: good });
  expect(service.status()).toMatchObject({ path: good, sizeBytes: MODEL_BYTES.length });
});

test('a chosen model that was deleted afterwards counts as missing', async () => {
  const { service } = createService();
  const good = join(dir, 'model.bin');
  writeFileSync(good, MODEL_BYTES);
  await service.choose({ path: good });
  rmSync(good);
  expect(service.status().path).toBeUndefined();
});

test('识别方式：默认本地 whisper，切到 API 后按所选语音识别模型识别', async () => {
  const { service } = createService();
  expect(service.status().engine).toBe('local');
  await expect(service.recognizer()).rejects.toThrow(
    expect.objectContaining({ code: 'SUBTITLE_MODEL_MISSING' }),
  );

  const good = join(dir, 'ggml-base.en.bin');
  writeFileSync(good, MODEL_BYTES);
  await service.choose({ path: good });
  expect((await service.recognizer()).cacheKey).toBe(`local:${good}:${MODEL_BYTES.length}`);

  expect(() => service.setEngine({ engine: 'api' })).toThrow(
    expect.objectContaining({ code: 'SUBTITLE_MODEL_MISSING' }),
  );
  expect(() =>
    service.setEngine({ engine: 'api', modelRef: { providerId: 'other', modelId: 'x' } }),
  ).toThrow(expect.objectContaining({ code: 'SPEECH_MODEL_UNAVAILABLE' }));
  const modelRef = { providerId: 'speech-provider', modelId: 'whisper' };
  expect(service.setEngine({ engine: 'api', modelRef })).toMatchObject({ engine: 'api', modelRef });
  expect((await service.recognizer()).cacheKey).toBe('api:speech-provider:whisper:whisper-1');
  // 本地模型的登记保留，切回本地即可继续用。
  expect(service.setEngine({ engine: 'local' })).toMatchObject({
    engine: 'local',
    path: good,
    modelRef,
  });
});

test('旧英文模型首次识别升级，多次识别共用下载，失败可重试', async () => {
  const { service } = createService();
  const englishOnly = Buffer.from(MODEL_BYTES);
  englishOnly.writeInt32LE(51864, 4);
  mkdirSync(join(dir, 'models'));
  const legacyPath = join(dir, 'models', 'ggml-base.bin');
  writeFileSync(legacyPath, englishOnly);
  await service.choose({ path: legacyPath });
  failNext = true;
  await expect(service.recognizer()).rejects.toThrow(/503/);
  expect(service.status().path).toBe(legacyPath);
  let requests = 0;
  server.on('request', () => requests++);
  const [first, second] = await Promise.all([service.recognizer(), service.recognizer()]);
  expect(requests).toBe(1);
  expect(first.cacheKey).toBe(second.cacheKey);
  expect(service.status().path).not.toBe(legacyPath);
  expect(readFileSync(legacyPath).equals(englishOnly)).toBe(true);
  await service.choose({ path: legacyPath });
  expect((await service.recognizer()).cacheKey).toBe(first.cacheKey);
  expect(requests).toBe(1);
});

test('字幕提前 / 延后：默认 200 毫秒，只接受 0–2000 的整数', () => {
  const { service } = createService();
  expect(service.status().paddingMs).toBe(200);
  expect(service.setPadding({ paddingMs: 350 }).paddingMs).toBe(350);
  for (const paddingMs of [-1, 2001, 1.5, undefined])
    expect(() => service.setPadding({ paddingMs })).toThrow(
      expect.objectContaining({ code: 'INVALID_PADDING' }),
    );
  expect(service.status().paddingMs).toBe(350);
});
