import { expect, test } from 'vitest';
import { translateSubtitles } from '../../src/features/editing/subtitle-translation';
import { buildAss, buildSrt } from '../../src/features/editing/subtitles';

const subtitles = [
  { id: 'first', text: 'Hello!', startUs: 0, endUs: 1000000 },
  { id: 'second', text: 'Come in.', startUs: 1200000, endUs: 1900000 },
];

test('译文按编号与原文对应，两种导出使用同一段时间，上英文下译文', async () => {
  const translated = await translateSubtitles(
    subtitles,
    async () =>
      JSON.stringify([
        { id: 2, text: '请进。' },
        { id: 1, text: '你好！' },
      ]),
    () => {},
  );
  expect(translated).toHaveLength(4);
  expect(translated.slice(0, 2)).toEqual(subtitles);
  expect(translated[2]).toMatchObject({
    startUs: 0,
    endUs: 1000000,
    track: 'translation',
    text: '你好！',
  });
  expect(new Set(translated.map((item) => item.id)).size).toBe(4);
  const ass = buildAss(translated, { width: 1080, height: 1920 });
  expect(ass).toContain('\\pos(540,1708)}Hello!');
  expect(ass).toContain('\\pos(540,1805)}你好！');
  expect(buildSrt(translated, 2000000)).toBe(
    '1\n00:00:00,000 --> 00:00:01,000\nHello!\n你好！\n\n2\n00:00:01,200 --> 00:00:01,900\nCome in.\n请进。\n',
  );
});

test('译文错开时 SRT 按两条轨道的边界分段，成片按译文折行给原文留位', () => {
  const original = { ...subtitles[0], endUs: 900000 };
  const translated = {
    id: 'translated',
    track: 'translation' as const,
    text: '你好！',
    startUs: 300000,
    endUs: 1200000,
  };
  const cues = [original, translated];
  expect(buildSrt(cues, 1200000)).toBe(
    '1\n00:00:00,000 --> 00:00:00,300\nHello!\n\n2\n00:00:00,300 --> 00:00:00,900\nHello!\n你好！\n\n3\n00:00:00,900 --> 00:00:01,200\n你好！\n',
  );
  const ass = buildAss(
    cues,
    { width: 1080, height: 1920 },
    [],
    { color: '#FFE14D' },
    {
      first: { rows: ['Hello!'], width: 200 },
      translated: { rows: ['你', '好！'], width: 100 },
    },
    { language: 'zh-Hans', style: { color: '#FFFFFF', background: '#123456' } },
  );
  expect(ass).toContain(
    'Dialogue: 1,0:00:00.30,0:00:00.90,Default,,0,0,0,,{\\pos(540,1643)\\q2}Hello!',
  );
  expect(ass).toContain(
    'Dialogue: 1,0:00:00.90,0:00:01.20,Subtitle2,,0,0,0,,{\\pos(540,1805)\\q2}你\\N好！',
  );
  expect(ass).toContain('\\1c&H563412&');
});

test.each([
  'invalid',
  '[]',
  '[{"id":1,"text":"甲"},{"id":1,"text":"乙"}]',
  '[{"id":1,"text":"甲"},{"id":2,"text":" "}]',
])('拒绝无效或不完整的翻译：%s', async (reply) => {
  await expect(
    translateSubtitles(
      subtitles,
      async () => reply,
      () => {},
    ),
  ).rejects.toMatchObject({ code: 'INVALID_SUBTITLE_TRANSLATION' });
});

test('后续批次翻译失败保留全部原始字幕', async () => {
  const track = Array.from({ length: 25 }, (_, index) => ({ ...subtitles[0], id: String(index) }));
  const calls: number[] = [];
  await expect(
    translateSubtitles(
      track,
      async (lines) => {
        calls.push(lines.length);
        if (calls.length === 2) throw new Error('offline');
        return JSON.stringify(lines.map(({ id }) => ({ id, text: 'こんにちは。' })));
      },
      () => {},
    ),
  ).rejects.toThrow('offline');
  expect(calls).toEqual([24, 1]);
  expect(track.every((subtitle) => !('translation' in subtitle))).toBe(true);
});
