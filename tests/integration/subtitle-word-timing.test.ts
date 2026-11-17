import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { runMediaTool } from '../../src/features/media/process';
import { pcmSpeechRegions } from '../../src/features/editing/speech-regions';
import { whisperTranscribe } from '../../src/features/editing/subtitle-transcriber';
import { placeTranscript } from '../../src/features/editing/subtitles';

// 仅替换昂贵的外部推理，识别编排、模型类型读取、单词匹配与时间换算均走实际实现。
vi.mock('../../src/features/media/process', () => ({
  resolveToolPath: (name: string) => name,
  ffmpegFilterPath: (path: string) => path,
  runMediaTool: vi.fn(),
}));
vi.mock('../../src/features/editing/speech-regions', () => ({ pcmSpeechRegions: vi.fn() }));

test('部分命中人声也必须核对单词，Do not touch anything 不再晚出现或提前收起', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mk-word-timing-'));
  try {
    const modelPath = join(directory, 'renamed-model.bin');
    const header = Buffer.alloc(44);
    header.write('lmgg', 0, 'latin1');
    header.writeInt32LE(51864, 4);
    header.writeInt32LE(6, 20);
    await writeFile(modelPath, header);
    vi.mocked(pcmSpeechRegions).mockResolvedValue([
      { startMs: 8224, endMs: 8480, text: '' },
      { startMs: 9216, endMs: 9408, text: '' },
    ]);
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
