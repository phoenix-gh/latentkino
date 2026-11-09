import { describe, expect, test } from 'vitest';
import {
  buildAss,
  parseSpeechRegions,
  refineCueTiming,
  parseWhisperJson,
  placeTranscript,
  subtitleAt,
  subtitleStyle,
} from '../../src/features/editing/subtitles';

describe('parseWhisperJson', () => {
  test('reads one JSON object per line and drops non-speech markers', () => {
    const text = [
      '{"start":0,"end":5700,"text":" Oh dear! Emma, look at the kitchen. "}',
      '{"start":5700,"end":9000,"text":"[BLANK_AUDIO]"}',
      '{"start":9000,"end":9500,"text":"(upbeat music)"}',
      '',
      '{"start":9500,"end":14000,"text":"Could you go to the store please?"}',
    ].join('\n');
    expect(parseWhisperJson(text)).toEqual([
      { startMs: 0, endMs: 5700, text: 'Oh dear! Emma, look at the kitchen.' },
      { startMs: 9500, endMs: 14000, text: 'Could you go to the store please?' },
    ]);
  });

  test('keeps lines whose text has unescaped double quotes', () => {
    // whisper 不转义台词里的引号：讲解段引用原句时整行不是合法 JSON。
    const text = [
      '{"start":0,"end":3200,"text":" Today\'s phrase is "I didn\'t mean to". "}',
      '{"start":3200,"end":6000,"text":" Say "made with love" again. "}',
    ].join('\n');
    expect(parseWhisperJson(text)).toEqual([
      { startMs: 0, endMs: 3200, text: 'Today\'s phrase is "I didn\'t mean to".' },
      { startMs: 3200, endMs: 6000, text: 'Say "made with love" again.' },
    ]);
    // 不是 whisper 行格式的坏数据仍然报错，不静默吞掉。
    expect(() => parseWhisperJson('{"start":0,"end":')).toThrow();
  });
});

describe('placeTranscript', () => {
  test('offsets cues by the clip position and clips them to the clip end', () => {
    const clip = { startUs: 10_000_000, inUs: 500_000, outUs: 8_500_000 };
    const placed = placeTranscript(clip, [
      { startMs: 0, endMs: 3000, text: 'First line.' },
      { startMs: 2900, endMs: 6000, text: 'Second line.' },
      { startMs: 7900, endMs: 9000, text: 'Too late.' },
    ]);
    // 片段长 8 秒：第二句起点早于上一句终点时，上一句收在第二句开始处；
    // 最后一句只剩 0.1 秒，短于最短显示时长，丢弃。
    expect(placed).toEqual([
      { startUs: 10_000_000, endUs: 12_900_000, text: 'First line.' },
      { startUs: 12_900_000, endUs: 16_000_000, text: 'Second line.' },
    ]);
  });
});

describe('placeTranscript padding', () => {
  test('shows each line earlier and keeps it longer, splitting short gaps and staying inside the clip', () => {
    const clip = { startUs: 10_000_000, inUs: 0, outUs: 5_000_000 };
    const placed = placeTranscript(
      clip,
      [
        { startMs: 100, endMs: 1000, text: 'A' },
        { startMs: 1100, endMs: 2000, text: 'B' },
        { startMs: 3000, endMs: 4900, text: 'C' },
      ],
      300,
    );
    expect(placed).toEqual([
      // 片段开头之前不提前；A、B 之间只有 0.1 秒，各占一半。
      { startUs: 10_000_000, endUs: 11_050_000, text: 'A' },
      { startUs: 11_050_000, endUs: 12_300_000, text: 'B' },
      // C 结尾延后会超出片段，收在片段结尾。
      { startUs: 12_700_000, endUs: 15_000_000, text: 'C' },
    ]);
  });
});

describe('subtitleAt', () => {
  test('returns the subtitle covering the time, end exclusive', () => {
    const subtitles = [
      { id: 'a', startUs: 0, endUs: 2_000_000, text: 'A' },
      { id: 'b', startUs: 2_000_000, endUs: 4_000_000, text: 'B' },
    ];
    expect(subtitleAt(subtitles, 1_999_999)?.text).toBe('A');
    expect(subtitleAt(subtitles, 2_000_000)?.text).toBe('B');
    expect(subtitleAt(subtitles, 4_000_000)).toBeUndefined();
  });
});

describe('buildAss', () => {
  test('sizes the style from the frame and escapes override braces and line breaks', () => {
    const ass = buildAss(
      [
        { id: 'b', startUs: 61_250_000, endUs: 63_000_000, text: 'Second {x}' },
        { id: 'a', startUs: 0, endUs: 1_500_000, text: 'Line one\nline two' },
      ],
      { width: 1376, height: 768 },
    );
    const style = subtitleStyle({ width: 1376, height: 768 });
    expect(ass).toContain('PlayResX: 1376\nPlayResY: 768');
    expect(ass).toContain(`Style: Default,Arial,${style.fontSize},`);
    const events = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(events).toEqual([
      'Dialogue: 0,0:00:00.00,0:00:01.50,Default,,0,0,0,,Line one\\Nline two',
      'Dialogue: 0,0:01:01.25,0:01:03.00,Default,,0,0,0,,Second \\{x\\}',
    ]);
  });
});

describe('refineCueTiming', () => {
  test('starts each sentence where speech actually begins and caps its length by word count', () => {
    const sentences = [
      { startMs: 0, endMs: 7000, text: 'It is Saturday!' },
      { startMs: 7000, endMs: 8000, text: 'Yeah!' },
      { startMs: 8000, endMs: 13000, text: 'Dad, we need to talk to you.' },
    ];
    const speech = [
      { startMs: 5950, endMs: 7310, text: 'It is Saturday!' },
      { startMs: 7520, endMs: 12000, text: 'Yeah, dad, we need to talk.' },
    ];
    expect(refineCueTiming(sentences, speech)).toEqual([
      // 前面 5.95 秒没有人声；3 个词最多显示 1 + 3 × 0.45 秒。
      { startMs: 5950, endMs: 7000, text: 'It is Saturday!' },
      { startMs: 7000, endMs: 8000, text: 'Yeah!' },
      // 7 个词最多 4.15 秒：8 + 4.15 = 12.15，再被人声结束时间 12 收紧。
      { startMs: 8000, endMs: 12000, text: 'Dad, we need to talk to you.' },
    ]);
  });

  test('without speech regions only the word-count cap applies', () => {
    expect(refineCueTiming([{ startMs: 0, endMs: 9000, text: 'Hi there' }], undefined)).toEqual([
      { startMs: 0, endMs: 1900, text: 'Hi there' },
    ]);
  });
});

describe('parseSpeechRegions', () => {
  // 按 50 毫秒一个窗口生成 ametadata 打印的响度日志。
  function loudnessLog(levels: number[]) {
    return levels
      .flatMap((level, index) => [
        `[Parsed_ametadata_3 @ 0] frame:${index} pts:${index * 800} pts_time:${(index * 0.05).toFixed(2)}`,
        `[Parsed_ametadata_3 @ 0] lavfi.astats.Overall.RMS_level=${level === -Infinity ? '-inf' : level}`,
      ])
      .join('\n');
  }

  test('keeps loud speech, drops short or quiet sounds and bridges short pauses', () => {
    const quiet = Array<number>(8).fill(-80);
    const levels = [
      // 0.10–0.15 秒一声短促的响动：太短。
      ...[-80, -48, -28, -42, -80, -80],
      // 0.30–0.60 秒持续但偏轻：平均不到 -30 dB。
      ...[-33, -34, -33, -34, -33, -34],
      ...quiet,
      // 1.00–1.30 秒说话，中间 0.1 秒停顿接起来。
      ...[-18, -20, -60, -60, -19, -17],
      ...quiet,
      // 1.70–1.90 秒一个短词。
      ...[-22, -21, -20, -19, -Infinity],
    ];
    expect(parseSpeechRegions(loudnessLog(levels))).toEqual([
      { startMs: 1000, endMs: 1300, text: '' },
      { startMs: 1700, endMs: 1900, text: '' },
    ]);
  });

  test('no loudness output means no speech regions', () => {
    expect(parseSpeechRegions('')).toEqual([]);
  });
});

describe('refineCueTiming readability', () => {
  test('keeps a short exclamation on screen for at least a second within its sentence', () => {
    expect(
      refineCueTiming(
        [{ startMs: 7000, endMs: 8000, text: 'Yeah!' }],
        [{ startMs: 6900, endMs: 7140, text: '' }],
      ),
    ).toEqual([{ startMs: 7000, endMs: 8000, text: 'Yeah!' }]);
  });
});

describe('refineCueTiming overlap', () => {
  test('ignores the tail of the previous line that barely reaches into a sentence', () => {
    expect(
      refineCueTiming(
        [{ startMs: 8000, endMs: 13000, text: 'Can we buy a giant toy for mom?' }],
        [
          { startMs: 6720, endMs: 8070, text: '' },
          { startMs: 8940, endMs: 12410, text: '' },
        ],
      ),
    ).toEqual([{ startMs: 8940, endMs: 12410, text: 'Can we buy a giant toy for mom?' }]);
  });
});
