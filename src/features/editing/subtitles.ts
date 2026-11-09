/**
 * 成片字幕的纯函数：解析 ffmpeg whisper 的识别结果、把识别时间换算到时间轴、
 * 查找某一时刻的字幕、生成导出用的 ASS 字幕文件。实时预览和导出共用同一套样式比例，
 * 保证监视器里看到的字号、位置与烧进成片的一致。
 */
import { graphicAssEvents, graphicAssStyle, roundedRect, type EditGraphic } from './graphics';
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
  /** 这条字幕自己的外观，只写改过的项；其余沿用本视频的默认字幕样式（见 subtitle-style.ts）。 */
  style?: SubtitleStyle;
}

/** whisper 识别出的一句话，时间相对送去识别的那段音频开头（毫秒）。 */
export interface TranscriptCue {
  startMs: number;
  endMs: number;
  text: string;
}

/** 字幕最短显示时长；更短的字幕看不清，自动生成时丢弃，手动拉伸也不能短于它。 */
export const MIN_SUBTITLE_US = 200_000;

// whisper 把静音、音乐等非语音片段写成 [BLANK_AUDIO]、(music) 这类整句标记，不是台词。
const NON_SPEECH = /^[[(（【][^\])）】]*[\])）】]$/;

/** 是否是台词：空白和整句的非语音标记（[BLANK_AUDIO]、(music) 等）不算。 */
export function isSpeechText(text: string) {
  return !!text && !NON_SPEECH.test(text);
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
    const cueText = String(item.text ?? '').trim();
    const startMs = Number(item.start);
    const endMs = Number(item.end);
    if (!isSpeechText(cueText)) continue;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    cues.push({ startMs, endMs, text: cueText });
  }
  return cues;
}

// 一句话最长显示时长：1 秒起步，每个词再加 0.45 秒（慢速英语约每秒 2.2 个词）。
const BASE_DISPLAY_MS = 1000;
const PER_WORD_MS = 450;
// 字幕至少显示 1 秒才读得过来（不超出整句识别给出的结束时间）。
const MIN_READABLE_MS = 1000;
// 句子与说话时段重叠不足 0.2 秒时，多半是上一句的尾音落进了这一句，不算重叠。
const MIN_OVERLAP_MS = 200;
/** 送去测响度的窗口长度（毫秒），与 detectSpeechRegions 的 asetnsamples 对应。 */
export const LOUDNESS_WINDOW_MS = 50;
// 窗口响度达到 -35 dB 算有声音；相隔不超过 0.3 秒的有声窗口连成一段。
const VOICED_DB = -35;
const MAX_PAUSE_MS = 300;
// 一段声音至少 0.2 秒、平均响度达到 -30 dB 才当作说话：
// 脚步、碰撞等音效通常只有零点几秒，环境声则明显比人声轻。
const MIN_SPEECH_MS = 200;
const MIN_SPEECH_DB = -30;

/**
 * 解析 astats + ametadata 打印的逐窗口响度（RMS_level），得到说话时段（相对送检音频开头，毫秒）。
 * 没有响度输出时返回空数组，调用方按“没有说话时段”只做时长修正。
 */
export function parseSpeechRegions(log: string): TranscriptCue[] {
  const regions: { startMs: number; endMs: number; powers: number[] }[] = [];
  let windowStartMs = 0;
  for (const line of log.split(/\r?\n/)) {
    const time = /pts_time:(-?[\d.]+)/.exec(line);
    if (time) {
      windowStartMs = Math.round(Number(time[1]) * 1000);
      continue;
    }
    const level = /RMS_level=(-?[\d.]+|-inf)/.exec(line);
    if (!level) continue;
    const db = level[1] === '-inf' ? -Infinity : Number(level[1]);
    if (db < VOICED_DB) continue;
    const last = regions.at(-1);
    const power = 10 ** (db / 10);
    if (last && windowStartMs - last.endMs <= MAX_PAUSE_MS) {
      last.endMs = windowStartMs + LOUDNESS_WINDOW_MS;
      last.powers.push(power);
    } else {
      regions.push({
        startMs: windowStartMs,
        endMs: windowStartMs + LOUDNESS_WINDOW_MS,
        powers: [power],
      });
    }
  }
  return regions
    .filter((region) => {
      const meanPower = region.powers.reduce((sum, value) => sum + value, 0) / region.powers.length;
      return (
        region.endMs - region.startMs >= MIN_SPEECH_MS &&
        10 * Math.log10(meanPower) >= MIN_SPEECH_DB
      );
    })
    .map((region) => ({ startMs: region.startMs, endMs: region.endMs, text: '' }));
}

/**
 * 修正整句识别的时间。whisper 一次听完整段时句子文字最准，但常把前面的环境声、音效
 * 也算进第一句，句子结束时间也偏晚，字幕会在开口前好几秒就出现。
 * sounds 是按响度检测出的说话时段（见 parseSpeechRegions），精确到 50 毫秒：
 * 每句的开始取它与有声时段重叠部分的最早时刻，结束取重叠部分的最晚时刻，
 * 再按词数限制最长显示时长，并保证至少显示 1 秒。没有有声时段时只做时长限制。
 */
export function refineCueTiming(
  sentences: TranscriptCue[],
  sounds: TranscriptCue[] | undefined,
): TranscriptCue[] {
  return sentences.map((sentence) => {
    const overlapping = (sounds ?? []).filter(
      (region) =>
        Math.min(region.endMs, sentence.endMs) - Math.max(region.startMs, sentence.startMs) >=
        MIN_OVERLAP_MS,
    );
    let startMs = sentence.startMs;
    let endMs = sentence.endMs;
    if (overlapping.length) {
      startMs = Math.max(startMs, Math.min(...overlapping.map((region) => region.startMs)));
      endMs = Math.min(endMs, Math.max(...overlapping.map((region) => region.endMs)));
    }
    const words = sentence.text.split(/\s+/).filter(Boolean).length;
    endMs = Math.min(endMs, startMs + BASE_DISPLAY_MS + words * PER_WORD_MS);
    endMs = Math.max(endMs, Math.min(sentence.endMs, startMs + MIN_READABLE_MS));
    return {
      startMs,
      endMs: Math.max(endMs, startMs + MIN_SUBTITLE_US / 1000),
      text: sentence.text,
    };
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

function assTime(us: number) {
  const centiseconds = Math.round(us / 10_000);
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor(centiseconds / 6000) % 60;
  const seconds = Math.floor(centiseconds / 100) % 60;
  const fraction = centiseconds % 100;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${hours}:${pad(minutes)}:${pad(seconds)}.${pad(fraction)}`;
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
) {
  const metrics = subtitleStyle(frame);
  // 每种不同的外观写成一个 ASS 样式（背景框只能按样式设置，不能在单条字幕里改），
  // 外观相同的字幕共用一个；本视频默认外观叫 Default。
  const styleNames = new Map<string, string>();
  const styleLines: string[] = [];
  const styleName = (resolved: ResolvedSubtitleStyle) => {
    const key = JSON.stringify(resolved);
    let name = styleNames.get(key);
    if (!name) {
      name = styleNames.size ? `Subtitle${styleNames.size + 1}` : 'Default';
      styleNames.set(key, name);
      styleLines.push(subtitleAssStyleLine(name, resolved, metrics, frame));
    }
    return name;
  };
  styleName(resolveSubtitleStyle(defaultStyle, undefined));
  const events = [...subtitles]
    .sort((left, right) => left.startUs - right.startUs)
    .flatMap((item) => {
      const resolved = resolveSubtitleStyle(defaultStyle, item.style);
      const time = `${assTime(item.startUs)},${assTime(item.endUs)}`;
      const layout = layouts[item.id];
      // 没有界面量好的排版时（旧的调用方）交给 libass 自己折行，背景用 libass 的直角框。
      if (!layout?.rows.length)
        return [`Dialogue: 0,${time},${styleName(resolved)},,0,0,0,,${assText(item.text)}`];
      // 按量好的折行逐行写文字（\q2 不再自动折行），与预览的折行一致。
      const textStyle = styleName({ ...resolved, background: 'none', backgroundRadius: 0 });
      const text = `Dialogue: 1,${time},${textStyle},,0,0,0,,{\\q2}${layout.rows.map(assText).join('\\N')}`;
      if (resolved.background === 'none') return [text];
      // 背景：libass 的背景框只有直角，改为先画（圆角）矩形（绘图模式），宽度取最宽一行。
      // 一行高等于字号，框比文字四周各多出内边距，底边对齐字幕底边距。
      const box = subtitleBoxAssColor(resolved);
      const width = layout.width + metrics.padding * 2;
      const height = layout.rows.length * metrics.fontSize + metrics.padding * 2;
      const bottom = frame.height - metrics.marginV + metrics.padding;
      const drawing =
        `{\\an2\\pos(${Math.round(frame.width / 2)},${bottom})\\1c${box.fill}\\1a${box.alpha}` +
        `\\bord0\\shad0\\p1}` +
        roundedRect(width, height, Math.min(subtitleBoxRadius(resolved, metrics), height / 2));
      return [`Dialogue: 0,${time},${textStyle},,0,0,0,,${drawing}`, text];
    });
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
