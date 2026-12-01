import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { runMediaTool } from '../../src/features/media/process';
import { analyzePcmSpeech, type AudioSpeechFrame } from '../../src/features/editing/speech-regions';
import { whisperTranscribe } from '../../src/features/editing/subtitle-transcriber';
import { placeTranscript } from '../../src/features/editing/subtitles';

// 仅替换昂贵的外部推理，识别编排、模型类型读取、单词匹配与时间换算均走实际实现。
vi.mock('../../src/features/media/process', () => ({
  resolveToolPath: (name: string) => name,
  ffmpegFilterPath: (path: string) => path,
  runMediaTool: vi.fn(),
}));
vi.mock('../../src/features/editing/speech-regions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/features/editing/speech-regions')>();
  return {
    ...actual,
    analyzePcmSpeech: vi.fn(),
  };
});

async function createBaseModelHeader(directory: string) {
  const modelPath = join(directory, 'renamed-model.bin');
  const header = Buffer.alloc(44);
  header.write('lmgg', 0, 'latin1');
  header.writeInt32LE(51864, 4);
  header.writeInt32LE(6, 20);
  await writeFile(modelPath, header);
  return modelPath;
}

test('部分命中人声也必须核对单词，Do not touch anything 不再晚出现或提前收起', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-word-timing-'));
  try {
    const modelPath = await createBaseModelHeader(directory);
    vi.mocked(analyzePcmSpeech).mockResolvedValue({
      regions: [
        { startMs: 8224, endMs: 8480, text: '' },
        { startMs: 9216, endMs: 9408, text: '' },
      ],
      frames: [],
      durationMs: 13666,
    });
    vi.mocked(runMediaTool).mockImplementation(async (binary, args) => {
      if (binary.endsWith('whisper-cli.exe')) {
        // CLI 未指定正确模型或未关闭 Flash Attention 时不会返回有效 DTW 时间。
        const validDtw = args[args.indexOf('-dtw') + 1] === 'base.en' && args.includes('-nfa');
        await writeFile(
          args[args.indexOf('-of') + 1] + '.json',
          JSON.stringify({
            transcription: [
              {
                text: 'DO NOT TOUCH ANYTHING!',
                tokens: [
                  { text: ' DO', t_dtw: validDtw ? 706 : -1 },
                  { text: ' NOT', t_dtw: 760 },
                  { text: ' TOUCH', t_dtw: 792 },
                  { text: ' ANYTHING', t_dtw: 852 },
                  { text: '!', t_dtw: 930 },
                ],
              },
            ],
          }),
        );
      } else if (args.includes('-af')) {
        const filter = args[args.indexOf('-af') + 1];
        const output = filter.split('destination=')[1].split(':queue=')[0];
        await writeFile(
          output,
          JSON.stringify({ start: 0, end: 9360, text: 'Do not touch anything!' }),
        );
      } else {
        await writeFile(args.at(-1)!, Buffer.alloc(2));
      }
      return '';
    });
    const cues = await whisperTranscribe({
      path: join(directory, 'clip.mp4'),
      inUs: 0,
      outUs: 13666667,
      modelPath,
    });
    expect(cues).toEqual([{ startMs: 7060, endMs: 9300, text: 'Do not touch anything!' }]);
    expect(placeTranscript({ startUs: 0, inUs: 0, outUs: 13666667 }, cues, 500)).toEqual([
      { startUs: 6560000, endUs: 9800000, text: 'Do not touch anything!' },
    ]);
  } finally {
    vi.resetAllMocks();
    await rm(directory, { recursive: true, force: true });
  }
});

test('过滤吹气误识别并从长空隙补回漏掉的台词', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-word-gap-'));
  try {
    const modelPath = await createBaseModelHeader(directory);
    // 0–2s 有第一句，6.2–8.6s 活跃音频（笑声+漏检台词），9.8–12s 有最后一句；3.5–4.5s 吹气误识无人声帧。
    const frames: AudioSpeechFrame[] = [];
    for (let startMs = 0; startMs < 12250; startMs += 32) {
      const endMs = Math.min(12250, startMs + 32);
      const isSpeech = (startMs >= 288 && endMs <= 1800) || (startMs >= 9840 && endMs <= 12200);
      const isGapVoice = startMs >= 6200 && endMs <= 8600;
      const isBlow = startMs >= 3500 && endMs <= 4500;
      frames.push({
        startMs,
        endMs,
        probability: isSpeech ? 0.99 : isBlow ? 0.25 : 0.05,
        rms: isSpeech || isGapVoice ? 0.08 : 0.001,
      });
    }
    vi.mocked(analyzePcmSpeech).mockResolvedValue({
      regions: [
        { startMs: 288, endMs: 1800, text: '' },
        { startMs: 9840, endMs: 12200, text: '' },
      ],
      frames,
      durationMs: 12250,
    });
    vi.mocked(runMediaTool).mockImplementation(async (binary, args) => {
      if (binary.endsWith('whisper-cli.exe')) {
        const outputBase = args[args.indexOf('-of') + 1];
        const isGapCall = outputBase.includes('gap-');
        await writeFile(
          outputBase + '.json',
          JSON.stringify({
            transcription: isGapCall
              ? [
                  {
                    text: ' [laughs] Not that hard!',
                    offsets: { from: 0, to: 2400 },
                    tokens: [
                      { text: ' [', t_dtw: 40, p: 0.2 },
                      { text: 'laughs', t_dtw: 60, p: 0.2 },
                      { text: ']', t_dtw: 90, p: 0.2 },
                      { text: ' Not', t_dtw: 140, p: 0.92 },
                      { text: ' that', t_dtw: 170, p: 0.96 },
                      { text: ' hard', t_dtw: 210, p: 0.95 },
                      { text: '!', t_dtw: 220, p: 0.9 },
                    ],
                  },
                ]
              : [
                  {
                    text: ' Okay blow on it',
                    offsets: { from: 0, to: 2000 },
                    tokens: [
                      { text: ' Okay', t_dtw: 50, p: 0.9 },
                      { text: ' blow', t_dtw: 100, p: 0.92 },
                      { text: ' on', t_dtw: 130, p: 0.98 },
                      { text: ' it', t_dtw: 160, p: 0.99 },
                    ],
                  },
                  {
                    text: ' Pfft!',
                    offsets: { from: 3500, to: 4500 },
                    tokens: [
                      { text: ' P', t_dtw: 360, p: 0.65 },
                      { text: 'ff', t_dtw: 390, p: 0.35 },
                      { text: 't', t_dtw: 420, p: 0.35 },
                      { text: '!', t_dtw: 430, p: 0.7 },
                    ],
                  },
                  {
                    text: ' Oops too hard',
                    offsets: { from: 9500, to: 12250 },
                    tokens: [
                      { text: ' Oops', t_dtw: 990, p: 0.9 },
                      { text: ' too', t_dtw: 1050, p: 0.85 },
                      { text: ' hard', t_dtw: 1120, p: 0.96 },
                    ],
                  },
                ],
          }),
        );
      } else if (args.includes('-af')) {
        const filter = args[args.indexOf('-af') + 1];
        const output = filter.split('destination=')[1].split(':queue=')[0];
        await writeFile(
          output,
          [
            JSON.stringify({ start: 0, end: 2000, text: 'Okay blow on it' }),
            JSON.stringify({ start: 3500, end: 4500, text: 'Pfft!' }),
            JSON.stringify({ start: 9500, end: 12250, text: 'Oops too hard' }),
          ].join('\n'),
        );
      } else {
        await writeFile(args.at(-1)!, Buffer.alloc(16000 * 2 * 13));
      }
      return '';
    });

    const cues = await whisperTranscribe({
      path: join(directory, 'clip.mp4'),
      inUs: 0,
      outUs: 12250000,
      modelPath,
    });
    expect(cues.map((cue) => cue.text)).toEqual([
      'Okay blow on it',
      'Not that hard!',
      'Oops too hard',
    ]);
    expect(cues[1].startMs).toBeGreaterThan(7000);
    expect(cues[1].endMs).toBeLessThan(8800);
  } finally {
    vi.resetAllMocks();
    await rm(directory, { recursive: true, force: true });
  }
});
