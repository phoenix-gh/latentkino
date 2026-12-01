import { afterEach, beforeEach, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFrameFixture } from '../helpers/continuous-fixture';
import { resolveToolPath, runMediaTool } from '../../src/features/media/process';
import {
  apiTranscribe,
  transcriptionCues,
} from '../../src/features/editing/subtitle-api-transcriber';

let directory: string;
let server: Server;
let baseUrl: string;
let requests: { path: string; body: string; authorization?: string }[];
// verbose_json 不被支持时（如 gpt-4o-transcribe）服务返回 400，改用 json 重试。
let rejectVerbose = false;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'mk-speech-api-'));
  requests = [];
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('latin1');
    requests.push({ path: req.url ?? '', body, authorization: req.headers.authorization });
    res.setHeader('Content-Type', 'application/json');
    const verbose = body.includes('verbose_json');
    if (verbose && rejectVerbose) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: 'response_format verbose_json not supported' } }));
      return;
    }
    res.end(
      JSON.stringify(
        verbose
          ? {
              text: 'Hello there. How are you?',
              segments: [
                { start: 0.2, end: 1.1, text: ' Hello there.' },
                { start: 1.1, end: 1.6, text: ' [BLANK_AUDIO]' },
                { start: 1.6, end: 2.4, text: ' How are you?' },
              ],
            }
          : { text: 'Hello there. How are you?' },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1`;
});
afterEach(async () => {
  rejectVerbose = false;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(directory, { recursive: true, force: true });
});

const provider = () => ({
  id: 'p',
  name: 'P',
  apiType: 'chat-completions' as const,
  baseUrl,
  apiKey: 'secret',
  headers: [],
  enabled: true,
  models: [],
  revision: 1,
  createdAt: '',
  updatedAt: '',
});
const model = { id: 'm', name: 'Whisper', model: 'whisper-1', timeoutMs: 30000 };

async function speechFixture() {
  const path = join(directory, 'speech.wav');
  await runMediaTool(resolveToolPath('ffmpeg'), [
    '-y',
    '-f',
    'lavfi',
    '-i',
    "flite=text='This is a test of automatic subtitles with several words spoken clearly':voice=slt",
    '-af',
    'apad',
    '-t',
    '6',
    path,
  ]);
  return path;
}

test('上传片段裁剪范围内的音频，按 verbose_json 的分句时间生成字幕', async () => {
  const video = await speechFixture();
  const cues = await apiTranscribe(provider(), model, { path: video, inUs: 0, outUs: 6_000_000 });
  expect(cues.map((cue) => cue.text)).toEqual(['Hello there.', 'How are you?']);
  expect(cues[0].startMs).toBeGreaterThanOrEqual(200);
  expect(cues[0].endMs).toBeLessThanOrEqual(1100);
  expect(cues[1].startMs).toBeGreaterThanOrEqual(1600);
  expect(cues[1].endMs).toBeLessThanOrEqual(2400);
  expect(requests).toHaveLength(1);
  expect(requests[0].path).toBe('/v1/audio/transcriptions');
  expect(requests[0].authorization).toBe('Bearer secret');
  expect(requests[0].body).toContain('whisper-1');
  expect(requests[0].body).toContain('name="file"; filename="audio.mp3"');
  expect(requests[0].body).toContain('segment');
  expect(requests[0].body).not.toContain('name="language"');
});

test('模型不支持分句时间时退回纯文字，整段作为一条字幕', async () => {
  rejectVerbose = true;
  const video = await speechFixture();
  const cues = await apiTranscribe(provider(), model, { path: video, inUs: 0, outUs: 6_000_000 });
  expect(cues).toHaveLength(1);
  expect(cues[0].text).toBe('Hello there. How are you?');
  expect(cues[0].startMs).toBeGreaterThan(0);
  expect(cues[0].endMs).toBeLessThan(5500);
  expect(requests).toHaveLength(2);
  expect(requests[1].body).not.toContain('verbose_json');
  expect(requests[1].body).not.toContain('name="language"');
});

test('识别请求失败时说明 HTTP 状态', async () => {
  server.removeAllListeners('request');
  server.on('request', (_req, res) => {
    res.statusCode = 401;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: { message: 'bad key' } }));
  });
  const video = await createFrameFixture({ directory, kind: 'cfr', audio: true });
  await expect(
    apiTranscribe(provider(), model, { path: video, inUs: 0, outUs: 900000 }),
  ).rejects.toMatchObject({
    code: 'SPEECH_REQUEST_FAILED',
    message: expect.stringContaining('401'),
  });
});

test('transcriptionCues 忽略空白、非语音标记、重复幻觉与无 VAD 支撑的低置信环境音', () => {
  expect(transcriptionCues({ text: '  ' }, 1000)).toEqual([]);
  expect(transcriptionCues('Plain text reply', 1500)).toEqual([
    { startMs: 0, endMs: 1500, text: 'Plain text reply' },
  ]);
  const frames = [
    { startMs: 0, endMs: 1000, probability: 0.95, rms: 0.08 },
    { startMs: 1000, endMs: 4000, probability: 0.05, rms: 0.04 },
  ];
  expect(
    transcriptionCues(
      {
        segments: [
          {
            start: 0.1,
            end: 0.9,
            text: ' [laughs] Real line!',
            no_speech_prob: 0.1,
            avg_logprob: -0.2,
          },
          { start: 1.0, end: 1.8, text: ' Pfft!', no_speech_prob: 0.2, avg_logprob: -0.8 },
          { start: 1.8, end: 2.5, text: ' Wind noise', no_speech_prob: 0.85, avg_logprob: -0.2 },
          { start: 2.5, end: 3.2, text: ' Loop loop loop', compression_ratio: 2.8 },
          { start: 3.2, end: 3.8, text: ' [ [' },
        ],
      },
      4000,
      frames,
    ),
  ).toEqual([{ startMs: 100, endMs: 900, text: 'Real line!' }]);
});

test('每次识别请求都写进控制台日志，重试单独一条，日志里不含音频内容', async () => {
  rejectVerbose = true;
  const entries: any[] = [];
  const logs = {
    start: (entry: any) => {
      entries.push({ ...entry, status: 'pending' });
      return String(entries.length);
    },
    finish: (id: string, patch: any) => entries.push({ id, ...patch }),
  };
  const video = await createFrameFixture({ directory, kind: 'cfr', audio: true });
  await apiTranscribe(
    provider(),
    model,
    { path: video, inUs: 0, outUs: 900000, logContext: { segmentTitle: '开场' } },
    logs,
  );
  expect(entries.map((entry) => entry.status)).toEqual([
    'pending',
    'failed',
    'pending',
    'succeeded',
  ]);
  expect(entries[0]).toMatchObject({
    provider: 'P',
    model: 'whisper-1',
    endpoint: baseUrl + '/audio/transcriptions',
    context: { stage: 'subtitles', segmentTitle: '开场' },
    request: {
      response_format: 'verbose_json',
      file: expect.stringMatching(/^audio\.mp3（0\.90 秒/),
    },
  });
  expect(entries[1]).toMatchObject({
    httpStatus: 400,
    error: expect.stringContaining('verbose_json'),
  });
  expect(entries[2].request.response_format).toBe('json');
  expect(entries[3].response).toEqual({ text: 'Hello there. How are you?' });
});
