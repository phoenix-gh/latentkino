/**
 * 成片字幕的纯函数：解析 ffmpeg whisper 的识别结果、把识别时间换算到时间轴、
 * 查找某一时刻的字幕、生成导出用的 ASS 字幕文件。实时预览和导出共用同一套样式比例，
 * 保证监视器里看到的字号、位置与烧进成片的一致。
 */
import { graphicAssEvents, graphicAssStyle, roundedRect, type EditGraphic } from './graphics';
export { PUBLISH_LANGUAGES as SUBTITLE_TRANSLATION_LANGUAGES } from '../../shared/cover/publish';
import {
  resolveSubtitleStyle,
  subtitleAssStyleLine,
  subtitleBoxAssColor,
  subtitleBoxRadius,
  type ResolvedSubtitleStyle,
  type SubtitleLayout,
  type SubtitleStyle,
} from './subtitle-style';

/** 字幕轨上的一条字幕，时间是成片时间轴上的微秒。 */
export interface EditSubtitle {
  id: string;
  startUs: number;
  endUs: number;
  text: string;
  /** 缺省为原声轨；译文有独立的 id、时间和样式。 */
  track?: 'translation';
  /** 只记录本句覆盖的样式，其余沿用所在轨道的默认值。 */
  style?: SubtitleStyle;
}

export interface TranslationTrack {
  language: string;
  style?: SubtitleStyle;
}

type StoredSubtitle = EditSubtitle & { translation?: { language: string; text: string } };

/** 旧工程把译文内嵌在原句上。读取时拆轨，重复打开得到相同的 id，保存时再写入新格式。 */
export function upgradeSubtitleTracks<
  T extends {
    subtitles?: StoredSubtitle[];
    subtitleStyle?: SubtitleStyle;
    translationTrack?: TranslationTrack;
  },
>(document: T) {
  const language = document.subtitles?.find((item) => item.translation)?.translation?.language;
  if (!language || !document.subtitles) return document;
  const ids = new Set(document.subtitles.map((item) => item.id));
  const subtitles = document.subtitles.flatMap<EditSubtitle>(({ translation, ...source }) => {
    if (!translation) return [source];
    let id = source.id + '-translation';
    while (ids.has(id)) id += '-translation';
    ids.add(id);
    return [source, { ...source, id, track: 'translation', text: translation.text }];
  });
  return {
    ...document,
    subtitles,
    translationTrack: document.translationTrack ?? { language, style: document.subtitleStyle },
  };
}

interface SubtitleSpan {
  startUs: number;
  endUs: number;
  source?: EditSubtitle;
  translation?: EditSubtitle;
}

/** 任一轨的字幕开始或结束时分段，保证错开时间的两行在 SRT 和烧录成片中各自准时出现。 */
function bilingualSpans(subtitles: EditSubtitle[]): SubtitleSpan[] {
  const boundaries = subtitles
    .filter((item) => item.text.trim())
    .flatMap((item) => [
      { time: item.startUs, start: true, item },
      { time: item.endUs, start: false, item },
    ])
    .sort((left, right) => left.time - right.time);
  const source = new Set<EditSubtitle>();
  const translation = new Set<EditSubtitle>();
  const spans: SubtitleSpan[] = [];
  let startUs = 0;
  for (const boundary of boundaries) {
    if (boundary.time > startUs && (source.size || translation.size)) {
      spans.push({
        startUs,
        endUs: boundary.time,
        source: source.values().next().value,
        translation: translation.values().next().value,
      });
    }
    const active = boundary.item.track === 'translation' ? translation : source;
    if (boundary.start) active.add(boundary.item);
    else active.delete(boundary.item);
    startUs = boundary.time;
  }
  return spans;
}

/** whisper 识别出的一句话，时间相对送去识别的那段音频开头（毫秒）。 */
export interface TranscriptCue {
  startMs: number;
  endMs: number;
  text: string;
}

/** 字幕最短显示时长；更短的字幕看不清，自动生成时丢弃，手动拉伸也不能短于它。 */
export const MIN_SUBTITLE_US = 200_000;

/** 手动补字幕只使用播放头后的空隙，不覆盖已有字幕，也不越过成片结尾。 */
export function manualSubtitleRange(subtitles: EditSubtitle[], timeUs: number, durationUs: number) {
  const startUs = Math.max(0, Math.round(timeUs / 1000) * 1000);
  if (subtitleAt(subtitles, startUs)) return undefined;
  const nextStartUs = Math.min(
    ...subtitles
      .filter((subtitle) => subtitle.startUs > startUs)
      .map((subtitle) => subtitle.startUs),
  );
  const endUs = Math.min(startUs + 2000000, nextStartUs, durationUs);
  return endUs - startUs >= MIN_SUBTITLE_US ? { startUs, endUs } : undefined;
}

/** SRT 使用成片时间轴；裁掉片尾外的内容，毫秒取整后再过滤空区间。 */
export function buildSrt(subtitles: EditSubtitle[], durationUs: number): string {
  const entries = subtitles.some((item) => item.track === 'translation')
    ? bilingualSpans(subtitles).map(({ startUs, endUs, source, translation }) => ({
        startUs,
        endUs,
        text: [source?.text, translation?.text].filter(Boolean).join('\n'),
      }))
    : subtitles;
  const cues = entries
    .map((subtitle) => ({
      startMs: Math.round(Math.max(0, subtitle.startUs) / 1000),
      endMs: Math.round(Math.min(durationUs, subtitle.endUs) / 1000),
      text: subtitle.text.replace(/\r\n?/g, '\n').trim(),
    }))
    .filter((cue) => cue.endMs > cue.startMs && cue.text)
    .sort((first, second) => first.startMs - second.startMs || first.endMs - second.endMs);
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\n${srtTime(cue.startMs)} --> ${srtTime(cue.endMs)}\n${cue.text}\n`,
    )
    .join('\n');
}

function srtTime(milliseconds: number): string {
  const hours = Math.floor(milliseconds / 3600000);
  const minutes = Math.floor(milliseconds / 60000) % 60;
  const seconds = Math.floor(milliseconds / 1000) % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(milliseconds % 1000).padStart(3, '0')}`;
}

// whisper 常把静音、音乐、笑声等非语音写成 [BLANK_AUDIO]、(laughs)、*blows*、♪ 等标记；
// 有时整句都是标记，有时会夹在真实台词前面（如 "[laughs] Not that hard!"）。
const INLINE_NON_SPEECH =
  /\[[^\]]*\]|\([^)]*\)|【[^】]*】|（[^）]*）|\*[^*\n]+\*|[♪♫][^♪♫\n]*[♪♫]?/g;
const HAS_SPEECH_CHAR = /[\p{L}\p{N}]/u;

/** 去掉 Whisper 输出里的环境声/音乐标记；清理后不含文字或数字（如残缺括号 "[ ["、纯标点）时返回空串。 */
export function cleanSpeechText(text: string): string {
  const cleaned = text.replace(INLINE_NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  return HAS_SPEECH_CHAR.test(cleaned) ? cleaned : '';
}

/** 是否是有效台词：空白、纯非语音标记（[BLANK_AUDIO]、(music) 等）和纯标点不算。 */
export function isSpeechText(text: string) {
  return !!cleanSpeechText(text);
}

// ffmpeg whisper 写 JSON 时不转义台词里的双引号和反斜杠，台词带引号（如讲解段引用原句）时
// 这一行不是合法 JSON。按固定格式 {"start":毫秒,"end":毫秒,"text":"…"} 直接取出各字段：
// text 取第一个 "text":" 之后到行尾最后一个 "} 之前的全部内容。
const WHISPER_LINE =
  /^\s*\{\s*"start"\s*:\s*(-?[\d.]+)\s*,\s*"end"\s*:\s*(-?[\d.]+)\s*,\s*"text"\s*:\s*"([\s\S]*)"\s*\}\s*$/;

function parseWhisperLine(line: string): { start?: unknown; end?: unknown; text?: unknown } {
  try {
    return JSON.parse(line);
  } catch (error) {
    const match = WHISPER_LINE.exec(line);
    if (!match) throw error;
    return { start: match[1], end: match[2], text: match[3] };
  }
}

/** ffmpeg whisper 滤镜 format=json 的输出：每行一个 {start, end, text} 对象，时间为毫秒。 */
export function parseWhisperJson(text: string): TranscriptCue[] {
  const cues: TranscriptCue[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const item = parseWhisperLine(line);
    const cueText = cleanSpeechText(String(item.text ?? ''));
    const startMs = Number(item.start);
    const endMs = Number(item.end);
    if (!cueText) continue;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    cues.push({ startMs, endMs, text: cueText });
  }
  return cues;
}

// 一句话最长显示时长：1 秒起步，每个词再加 0.45 秒（慢速英语约每秒 2.2 个词）。
const BASE_DISPLAY_MS = 1000;
const PER_WORD_MS = 450;
const MIN_OVERLAP_MS = MIN_SUBTITLE_US / 1000;

/** 过短的交集可能只是上一句尾音，不能据此认定已定位到当前台词。 */
export function speechOverlapsCue(sentence: TranscriptCue, region: TranscriptCue): boolean {
  return (
    Math.min(region.endMs, sentence.endMs) - Math.max(region.startMs, sentence.startMs) >=
    MIN_OVERLAP_MS
  );
}

/**
 * 将句子边界收紧到实际人声范围，避免按词数截短或为可读性越过人声结尾。
 * 人声检测可能漏掉合成声、喊声和短台词；没有匹配范围时保留识别时间，不能删除已有台词。
 * undefined 仅兼容未提供检测结果的调用。
 * 用户设置的提前/延后量由 placeTranscript 统一应用。
 */
export function refineCueTiming(
  sentences: TranscriptCue[],
  speech: TranscriptCue[] | undefined,
): TranscriptCue[] {
  if (speech === undefined) {
    return sentences.map((sentence) => {
      const words = sentence.text.split(/\s+/).filter(Boolean).length;
      return {
        ...sentence,
        endMs: Math.min(sentence.endMs, sentence.startMs + BASE_DISPLAY_MS + words * PER_WORD_MS),
      };
    });
  }
  return sentences.flatMap((sentence) => {
    const overlapping = speech.filter((region) => speechOverlapsCue(sentence, region));
    if (!overlapping.length) return [{ ...sentence }];
    const startMs = Math.max(
      sentence.startMs,
      Math.min(...overlapping.map((region) => region.startMs)),
    );
    const endMs = Math.min(sentence.endMs, Math.max(...overlapping.map((region) => region.endMs)));
    return [{ startMs, endMs, text: sentence.text }];
  });
}

/**
 * 把一个片段的识别结果放到时间轴上：识别用的是片段裁剪范围内的音频，
 * 所以识别时间加上片段在时间轴上的开始位置即可。超出片段结尾的部分截掉，
 * 相邻两句重叠时前一句收在后一句开始处，过短的句子丢弃。
 */
export function placeTranscript(
  clip: { startUs: number; inUs: number; outUs: number; speed?: number },
  cues: TranscriptCue[],
  paddingMs = 0,
): Omit<EditSubtitle, 'id'>[] {
  // 识别时间是素材时间，变速片段按速度换算到时间轴。
  const speed = clip.speed ?? 1;
  const clipEndUs = clip.startUs + Math.round((clip.outUs - clip.inUs) / speed);
  const placed = cues
    .map((cue) => ({
      startUs: Math.round(clip.startUs + (cue.startMs * 1000) / speed),
      endUs: Math.min(clipEndUs, Math.round(clip.startUs + (cue.endMs * 1000) / speed)),
      text: cue.text,
    }))
    .sort((left, right) => left.startUs - right.startUs);
  for (let index = 0; index + 1 < placed.length; index++) {
    const next = placed[index + 1];
    if (placed[index].endUs > next.startUs) placed[index].endUs = next.startUs;
  }
  const spoken = placed.filter((item) => item.endUs - item.startUs >= MIN_SUBTITLE_US);
  return padSubtitles(spoken, paddingMs * 1000, clip.startUs, clipEndUs);
}

/**
 * 字幕在开口前提前显示、说完后延后消失 paddingUs。相邻两句的空隙不够两边各留时，
 * 从空隙中点分开；不超出片段在时间轴上的范围，不和别的片段的字幕重叠。
 */
function padSubtitles(
  subtitles: Omit<EditSubtitle, 'id'>[],
  paddingUs: number,
  clipStartUs: number,
  clipEndUs: number,
) {
  if (paddingUs <= 0) return subtitles;
  return subtitles.map((item, index) => {
    const previous = subtitles[index - 1];
    const next = subtitles[index + 1];
    const earliestUs = previous ? Math.round((previous.endUs + item.startUs) / 2) : clipStartUs;
    const latestUs = next ? Math.round((item.endUs + next.startUs) / 2) : clipEndUs;
    return {
      ...item,
      startUs: Math.max(item.startUs - paddingUs, earliestUs),
      endUs: Math.min(item.endUs + paddingUs, latestUs),
    };
  });
}

/** 某一时刻显示的字幕：开始时刻含在内，结束时刻不含。 */
export function subtitleAt(subtitles: EditSubtitle[], timeUs: number) {
  return subtitles.find((item) => item.startUs <= timeUs && timeUs < item.endUs);
}

/**
 * 字幕样式按画面尺寸换算：字号取画面短边的 6%，底边距取画面高度的 6%，
 * 左右各留 6% 画面宽度（未设最大宽度时），描边约为字号的 8%，背景框内边距为字号的 25%。
 * 横屏和竖屏都按短边定字号，竖屏字不会过大。
 */
export function subtitleStyle(frame: { width: number; height: number }) {
  const fontSize = Math.round(Math.min(frame.width, frame.height) * 0.06);
  return {
    fontSize,
    marginV: Math.round(frame.height * 0.06),
    marginH: Math.round(frame.width * 0.06),
    outline: Math.max(2, Math.round(fontSize * 0.08)),
    padding: Math.round(fontSize * 0.25),
  };
}

/** 原声在上，为译文的实际行数和两行各自的背景内边距留位。 */
export function sourceSubtitleOffset(
  metrics: ReturnType<typeof subtitleStyle>,
  translationRows: number,
) {
  return Math.max(1, translationRows) * metrics.fontSize + 2 * metrics.padding;
}

function assTime(us: number) {
  const centiseconds = Math.round(us / 10_000);
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor(centiseconds / 6000) % 60;
  const seconds = Math.floor(centiseconds / 100) % 60;
  const fraction = centiseconds % 100;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${hours}:${pad(minutes)}:${pad(seconds)}.${pad(fraction)}`;
}

/** 底部居中的文字锚点。已量过字时，把手动放置的文字和背景一起限制在成片画布内。 */
export function subtitleAnchor(
  frame: { width: number; height: number },
  look: ResolvedSubtitleStyle,
  layout: SubtitleLayout | undefined,
  trackOffset: number,
) {
  const metrics = subtitleStyle(frame);
  const inset =
    look.background === 'none' ? metrics.outline : Math.max(metrics.outline, metrics.padding);
  const halfWidth = Math.min(frame.width / 2, (layout?.width ?? 0) / 2 + inset);
  const lowest = frame.height - inset;
  const highest = Math.min(lowest, (layout?.rows.length ?? 1) * metrics.fontSize + inset);
  const x =
    look.positionX === undefined
      ? frame.width / 2
      : Math.min(frame.width - halfWidth, Math.max(halfWidth, frame.width * look.positionX));
  const y =
    look.positionY === undefined
      ? frame.height - metrics.marginV - trackOffset
      : Math.min(lowest, Math.max(highest, frame.height * look.positionY));
  return { x: Math.round(x), y: Math.round(y) };
}

// ASS 正文里花括号会被当成样式指令，换行要写成 \N；反斜杠没有转义写法，换成全角。
function assText(text: string) {
  return text
    .replace(/\\/g, '＼')
    .replace(/[{}]/g, (brace) => '\\' + brace)
    .replace(/\r?\n/g, '\\N');
}

/** 导出时烧进画面的 ASS 字幕：画布尺寸等于成片尺寸，样式见 subtitleStyle。 */
export function buildAss(
  subtitles: EditSubtitle[],
  frame: { width: number; height: number },
  graphics: EditGraphic[] = [],
  defaultStyle?: SubtitleStyle,
  layouts: Record<string, SubtitleLayout> = {},
  translationTrack?: TranslationTrack,
) {
  const metrics = subtitleStyle(frame);
  // 每种不同的外观写成一个 ASS 样式（背景框只能按样式设置，不能在单条字幕里改），
  // 外观相同的字幕共用一个；本视频默认外观叫 Default。
  const styleNames = new Map<string, string>();
  const styleLines: string[] = [];
  const styleName = (resolved: ResolvedSubtitleStyle) => {
    // 位置写在单个事件上，不同位置的字幕仍共用同一种字体和背景样式。
    const { positionX, positionY, ...appearance } = resolved;
    const key = JSON.stringify(appearance);
    let name = styleNames.get(key);
    if (!name) {
      name = styleNames.size ? `Subtitle${styleNames.size + 1}` : 'Default';
      styleNames.set(key, name);
      styleLines.push(subtitleAssStyleLine(name, resolved, metrics, frame));
    }
    return name;
  };
  styleName(resolveSubtitleStyle(defaultStyle, undefined));
  function renderCue(item: EditSubtitle, startUs: number, endUs: number, offset?: number) {
    const trackStyle = item.track === 'translation' ? translationTrack?.style : defaultStyle;
    const resolved = resolveSubtitleStyle(trackStyle, item.style);
    const time = `${assTime(startUs)},${assTime(endUs)}`;
    const layout = layouts[item.id];
    const anchor = subtitleAnchor(frame, resolved, layout, offset ?? 0);
    const position =
      offset !== undefined || resolved.positionX !== undefined || resolved.positionY !== undefined
        ? `\\pos(${anchor.x},${anchor.y})`
        : '';
    // 没有界面量好的排版时（旧的调用方）交给 libass 自己折行，背景用 libass 的直角框。
    if (!layout?.rows.length)
      return [
        `Dialogue: 0,${time},${styleName(resolved)},,0,0,0,,${position ? '{' + position + '}' : ''}${assText(item.text)}`,
      ];
    // 按量好的折行逐行写文字（\q2 不再自动折行），与预览的折行一致。
    const textStyle = styleName({ ...resolved, background: 'none', backgroundRadius: 0 });
    const text = `Dialogue: 1,${time},${textStyle},,0,0,0,,{${position}\\q2}${layout.rows.map(assText).join('\\N')}`;
    if (resolved.background === 'none') return [text];
    // 背景：libass 的背景框只有直角，改为先画（圆角）矩形（绘图模式），宽度取最宽一行。
    // 一行高等于字号，框比文字四周各多出内边距，底边对齐字幕底边距。
    const box = subtitleBoxAssColor(resolved);
    const width = layout.width + metrics.padding * 2;
    const height = layout.rows.length * metrics.fontSize + metrics.padding * 2;
    const bottom = anchor.y + metrics.padding;
    const drawing =
      `{\\an2\\pos(${anchor.x},${bottom})\\1c${box.fill}\\1a${box.alpha}` +
      `\\bord0\\shad0\\p1}` +
      roundedRect(width, height, Math.min(subtitleBoxRadius(resolved, metrics), height / 2));
    return [`Dialogue: 0,${time},${textStyle},,0,0,0,,${drawing}`, text];
  }
  const bilingual = !!translationTrack || subtitles.some((item) => item.track === 'translation');
  const events = bilingual
    ? bilingualSpans(subtitles).flatMap(({ source, translation, startUs, endUs }) => {
        const rows = translation
          ? (layouts[translation.id]?.rows.length ?? translation.text.split('\n').length)
          : 0;
        return [
          ...(source ? renderCue(source, startUs, endUs, sourceSubtitleOffset(metrics, rows)) : []),
          ...(translation ? renderCue(translation, startUs, endUs, 0) : []),
        ];
      })
    : [...subtitles]
        .sort((left, right) => left.startUs - right.startUs)
        .flatMap((item) => renderCue(item, item.startUs, item.endUs));
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    `PlayResX: ${frame.width}`,
    `PlayResY: ${frame.height}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    graphicAssStyle(),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    // 图文（词汇卡、角标、标题等）和字幕写在同一个文件里，层级更高，盖在字幕上面。
    ...graphicAssEvents(graphics, frame),
    '',
  ].join('\n');
}
