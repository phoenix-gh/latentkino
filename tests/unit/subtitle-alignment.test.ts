import { expect, test } from 'vitest';
import { alignTranscriptCues } from '../../src/features/editing/subtitle-alignment';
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
