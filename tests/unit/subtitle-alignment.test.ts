import { expect, test } from 'vitest';
import type { AudioSpeechFrame } from '../../src/features/editing/speech-regions';
import {
  alignTranscriptCues,
  extractAlignedCues,
} from '../../src/features/editing/subtitle-alignment';
import { placeTranscript } from '../../src/features/editing/subtitles';

const sentences = [{ startMs: 0, endMs: 9540, text: 'Look at the living room!' }];
// EP03 原声：普通分句时间从 0 开始；DTW 的单词位置在 5.66 秒以后。
const response = {
  transcription: [
    {
      text: ' Look at the living room.',
      tokens: [
        { text: '[_BEG_]', t_dtw: -1 },
        { text: ' Look', t_dtw: 566 },
        { text: ' at', t_dtw: 598 },
        { text: ' the', t_dtw: 618 },
        { text: ' living', t_dtw: 650 },
        { text: ' room', t_dtw: 696 },
        { text: '.', t_dtw: 792 },
        { text: '[_TT_475]', t_dtw: -1 },
      ],
    },
  ],
};

test('单词对齐排除讲话前的环境声，并在对齐后应用前后 500ms', () => {
  const cues = alignTranscriptCues(sentences, response, 13666);
  expect(cues).toEqual([{ startMs: 5660, endMs: 7920, text: 'Look at the living room!' }]);
  expect(placeTranscript({ startUs: 0, inUs: 0, outUs: 13666000 }, cues, 500)).toEqual([
    { startUs: 5160000, endUs: 8420000, text: 'Look at the living room!' },
  ]);
});

test('人声检测只命中中间音节时，不把整句压缩到中间音节', () => {
  const cues = alignTranscriptCues(
    [{ startMs: 0, endMs: 9360, text: 'Do not touch anything!' }],
    {
      transcription: [
        {
          text: 'DO NOT TOUCH ANYTHING!',
          tokens: [
            { text: ' DO', t_dtw: 706 },
            { text: ' NOT', t_dtw: 760 },
            { text: ' T', t_dtw: 792 },
            { text: 'OU', t_dtw: 804 },
            { text: 'CH', t_dtw: 822 },
            { text: ' ANY', t_dtw: 852 },
            { text: 'THING', t_dtw: 900 },
            { text: '!', t_dtw: 930 },
          ],
        },
      ],
    },
    13666,
    [
      { startMs: 8224, endMs: 8480, text: '' },
      { startMs: 9216, endMs: 9408, text: '' },
    ],
  );
  expect(cues).toEqual([{ startMs: 7060, endMs: 9300, text: 'Do not touch anything!' }]);
});

test('人声边界覆盖首尾单词时保留声学边界，不让标点的对齐时间延长字幕', () => {
  expect(
    alignTranscriptCues(sentences, response, 13666, [{ startMs: 5400, endMs: 7500, text: '' }]),
  ).toEqual([{ startMs: 5400, endMs: 7500, text: sentences[0].text }]);
});

test('不同台词或未启用 DTW 的结果不能用来改写已有时间', () => {
  expect(alignTranscriptCues(sentences, { transcription: [] }, 13666)).toEqual(sentences);
  expect(
    alignTranscriptCues(
      sentences,
      { transcription: [{ text: 'Goodbye!', tokens: response.transcription[0].tokens }] },
      13666,
    ),
  ).toEqual(sentences);
  expect(
    alignTranscriptCues(
      sentences,
      { transcription: [{ text: sentences[0].text, tokens: [{ text: ' Look', t_dtw: -1 }] }] },
      13666,
    ),
  ).toEqual(sentences);
});

test('重复台词按原始时间重叠配对，不跳到另一次说话', () => {
  const repeated = {
    transcription: [
      response.transcription[0],
      {
        ...response.transcription[0],
        tokens: response.transcription[0].tokens.map((token) => ({
          ...token,
          t_dtw: token.t_dtw < 0 ? -1 : token.t_dtw + 1500,
        })),
      },
    ],
  };
  expect(
    alignTranscriptCues([{ ...sentences[0], startMs: 19000, endMs: 25000 }], repeated, 26000),
  ).toEqual([{ startMs: 20660, endMs: 22920, text: sentences[0].text }]);
});

function framesFor(
  durationMs: number,
  speechWindows: [number, number, number][],
): AudioSpeechFrame[] {
  const frames: AudioSpeechFrame[] = [];
  for (let startMs = 0; startMs < durationMs; startMs += 32) {
    const endMs = Math.min(durationMs, startMs + 32);
    const hit = speechWindows.find(([from, to]) => endMs > from && startMs < to);
    frames.push({ startMs, endMs, probability: hit ? hit[2] : 0.02, rms: hit ? 0.08 : 0.03 });
  }
  return frames;
}

test('无 VAD 人声支撑且词级置信度低的吹气/环境音误识别被过滤，低声或笑中真台词保留', () => {
  // 模拟吹气段（9.5–11.1s 无人声帧，Pfft! 平均置信度 0.48）紧挨真实台词（11.23–12.1s）。
  const frames = framesFor(12250, [
    [9500, 10000, 0.32],
    [11232, 12096, 0.98],
  ]);
  const speech = [{ startMs: 11232, endMs: 12096, text: '' }];
  const cli = {
    transcription: [
      {
        text: ' Pfft!',
        offsets: { from: 9000, to: 11000 },
        tokens: [
          { text: ' P', t_dtw: 978, p: 0.72 },
          { text: 'ff', t_dtw: 996, p: 0.36 },
          { text: 't', t_dtw: 1118, p: 0.35 },
          { text: '!', t_dtw: 1118, p: 0.8 },
        ],
      },
      {
        text: ' Blow on it!',
        offsets: { from: 11000, to: 12250 },
        tokens: [
          { text: ' Blow', t_dtw: 1140, p: 0.97 },
          { text: ' on', t_dtw: 1166, p: 1.0 },
          { text: ' it', t_dtw: 1186, p: 1.0 },
          { text: '!', t_dtw: 1222, p: 0.83 },
        ],
      },
    ],
  };
  expect(
    alignTranscriptCues(
      [
        { startMs: 9000, endMs: 11000, text: 'Pfft!' },
        { startMs: 11000, endMs: 12250, text: 'Blow on it!' },
      ],
      cli,
      12250,
      speech,
      frames,
    ),
  ).toEqual([{ startMs: 11232, endMs: 12096, text: 'Blow on it!' }]);

  // 轻声台词无人声帧但词级置信度高（0.68），以及有短人声帧（0.65）的短句都不误删。
  const whisperFrames = framesFor(6000, [
    [800, 3500, 0.32],
    [4100, 4200, 0.65],
  ]);
  expect(
    extractAlignedCues(
      {
        transcription: [
          {
            text: ' Shh. Be quiet, please.',
            offsets: { from: 0, to: 4000 },
            tokens: [
              { text: ' Shh', t_dtw: 82, p: 0.62 },
              { text: '.', t_dtw: 110, p: 0.9 },
              { text: ' Be', t_dtw: 180, p: 0.72 },
              { text: ' quiet', t_dtw: 240, p: 0.7 },
              { text: ' please', t_dtw: 320, p: 0.68 },
            ],
          },
          {
            text: ' Cheer up!',
            offsets: { from: 4000, to: 5200 },
            tokens: [
              { text: ' Cheer', t_dtw: 412, p: 0.48 },
              { text: ' up', t_dtw: 440, p: 0.54 },
              { text: '!', t_dtw: 460, p: 0.9 },
            ],
          },
        ],
      },
      6000,
      [],
      whisperFrames,
    ),
  ).toEqual([
    { startMs: 820, endMs: 3200, text: 'Shh. Be quiet, please.' },
    { startMs: 4120, endMs: 4600, text: 'Cheer up!' },
  ]);
});

test('段落前缀夹带 [laughs] 时只按真实台词计算 DTW 时间与置信度，且过滤对齐器判定为纯音效的误识句', () => {
  const frames = framesFor(6000, []);
  const extracted = extractAlignedCues(
    {
      transcription: [
        {
          text: ' [laughs] Not that hard!',
          offsets: { from: 0, to: 4500 },
          tokens: [
            { text: ' [', t_dtw: 100, p: 0.1 },
            { text: 'laughs', t_dtw: 120, p: 0.15 },
            { text: ']', t_dtw: 180, p: 0.1 },
            { text: ' Not', t_dtw: 260, p: 0.94 },
            { text: ' that', t_dtw: 290, p: 0.98 },
            { text: ' hard', t_dtw: 340, p: 0.92 },
            { text: '!', t_dtw: 350, p: 0.9 },
          ],
        },
      ],
    },
    6000,
    [],
    frames,
  );
  expect(extracted).toEqual([{ startMs: 2600, endMs: 3500, text: 'Not that hard!' }]);

  // ffmpeg 识别出 Pfft! 但 whisper-cli 把同一时段标成 (blowing) 且无 VAD 人声帧时也一并丢弃。
  expect(
    alignTranscriptCues(
      [{ startMs: 1000, endMs: 2500, text: 'Pfft!' }],
      {
        transcription: [
          {
            text: ' (blowing)',
            offsets: { from: 1000, to: 2500 },
            tokens: [{ text: ' (blowing)', t_dtw: 150, p: 0.4 }],
          },
        ],
      },
      6000,
      [],
      frames,
    ),
  ).toEqual([]);
});
