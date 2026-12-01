/** 用文字与音频的 DTW 对齐修正分句时间，并结合逐帧 VAD 与词级置信度过滤环境声误识别。 */
import { hasSpeechInRange, type AudioSpeechFrame } from './speech-regions';
import { cleanSpeechText, type TranscriptCue } from './subtitles';

interface AlignedToken {
  text: string;
  t_dtw: number;
  p?: number;
}

interface AlignedSegment {
  text: string;
  offsets?: { from?: number; to?: number };
  tokens: AlignedToken[];
}

interface ParsedCandidate {
  startMs: number;
  endMs: number;
  text: string;
  validDtw: boolean;
  ambientHallucination: boolean;
}

interface NonSpeechSpan {
  startMs: number;
  endMs: number;
}

// 无 Silero VAD 人声帧支撑且词级平均置信度低于该值，按环境音/吹气误识别过滤（如 "Pfft!"）。
const LOW_CONFIDENCE_NO_VAD_THRESHOLD = 0.6;

function normalizedText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * 去掉 Whisper 段落里夹带的非语音标注 token（如 [laughs]、(sighs)、*blows*、♪），
 * 避免括号里的音效拉偏 DTW 首词时间或压低真实台词的词级置信度。
 */
function spokenTokens(tokens: AlignedToken[]): AlignedToken[] {
  const spoken: AlignedToken[] = [];
  let bracketDepth = 0;
  let parenDepth = 0;
  let inAsterisk = false;
  for (const token of tokens) {
    if (typeof token.text !== 'string' || token.text.startsWith('[_')) continue;
    let visible = '';
    for (const character of token.text) {
      if (character === '[' || character === '【') {
        bracketDepth++;
        continue;
      }
      if (character === ']' || character === '】') {
        bracketDepth = Math.max(0, bracketDepth - 1);
        continue;
      }
      if (character === '(' || character === '（') {
        parenDepth++;
        continue;
      }
      if (character === ')' || character === '）') {
        parenDepth = Math.max(0, parenDepth - 1);
        continue;
      }
      if (character === '*') {
        inAsterisk = !inAsterisk;
        continue;
      }
      if (character === '♪' || character === '♫') continue;
      if (bracketDepth === 0 && parenDepth === 0 && !inAsterisk) visible += character;
    }
    if (visible.trim()) spoken.push({ ...token, text: visible });
  }
  return spoken;
}

function segmentRange(segment: AlignedSegment, durationMs: number): NonSpeechSpan | undefined {
  const startMs = Number(segment.offsets?.from);
  const endMs = Number(segment.offsets?.to);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return undefined;
  return {
    startMs: Math.max(0, startMs),
    endMs: Math.min(durationMs, endMs),
  };
}

function parseAlignedResponse(
  response: unknown,
  durationMs: number,
  speech: readonly TranscriptCue[],
  frames?: readonly AudioSpeechFrame[],
): { candidates: ParsedCandidate[]; nonSpeechSpans: NonSpeechSpan[] } | undefined {
  const segments = (response as { transcription?: AlignedSegment[] })?.transcription;
  if (!Array.isArray(segments)) return undefined;
  const candidates: ParsedCandidate[] = [];
  const nonSpeechSpans: NonSpeechSpan[] = [];
  for (const segment of segments) {
    if (typeof segment.text !== 'string' || !Array.isArray(segment.tokens)) continue;
    const cleaned = cleanSpeechText(segment.text);
    const fallbackRange = segmentRange(segment, durationMs);
    if (!cleaned) {
      if (fallbackRange) nonSpeechSpans.push(fallbackRange);
      continue;
    }
    const tokens = spokenTokens(segment.tokens);
    const words = tokens.filter((token) => normalizedText(token.text));
    if (!words.length) {
      if (fallbackRange) nonSpeechSpans.push(fallbackRange);
      continue;
    }
    // 关闭 Flash Attention 才能得到 DTW；-1 不能退回普通的插值单词时间。
    const validDtw =
      tokens.every((token) => Number.isFinite(token.t_dtw) && token.t_dtw >= 0) &&
      tokens.every((token, index) => index === 0 || token.t_dtw >= tokens[index - 1].t_dtw);
    const firstWordMs = validDtw ? words[0].t_dtw * 10 : fallbackRange?.startMs;
    const lastWordMs = validDtw ? words.at(-1)!.t_dtw * 10 : fallbackRange?.endMs;
    if (firstWordMs === undefined || lastWordMs === undefined) continue;
    const probabilities = words
      .map((token) => token.p)
      .filter(
        (probability): probability is number =>
          typeof probability === 'number' && Number.isFinite(probability),
      );
    const averageProbability = probabilities.length
      ? probabilities.reduce((sum, probability) => sum + probability, 0) / probabilities.length
      : undefined;
    const hasVadSpeech = frames ? hasSpeechInRange(frames, firstWordMs, lastWordMs) : undefined;
    const ambientHallucination =
      averageProbability !== undefined &&
      averageProbability < LOW_CONFIDENCE_NO_VAD_THRESHOLD &&
      hasVadSpeech === false;
    // VAD 只有覆盖对应首/尾单词时才提供该端边界；命中中间音节不代表找到了整句。
    const onset = speech.find(
      (region) => region.startMs <= firstWordMs && region.endMs > firstWordMs,
    );
    const ending = speech.find(
      (region) => region.startMs <= lastWordMs && region.endMs > lastWordMs,
    );
    const startMs = Math.max(0, onset?.startMs ?? firstWordMs);
    const rawEndMs = validDtw ? tokens.at(-1)!.t_dtw * 10 : lastWordMs;
    const endMs = Math.min(durationMs, ending?.endMs ?? Math.max(lastWordMs, rawEndMs));
    if (endMs <= startMs) continue;
    if (ambientHallucination) nonSpeechSpans.push({ startMs, endMs });
    candidates.push({ startMs, endMs, text: cleaned, validDtw, ambientHallucination });
  }
  return { candidates, nonSpeechSpans };
}

/**
 * 直接从 whisper-cli 的完整 JSON 提取过滤后的台词（用于空隙漏检重跑）。
 * 同时保留 DTW 时间、人声边界收紧和环境音低置信过滤。
 */
export function extractAlignedCues(
  response: unknown,
  durationMs: number,
  speech: readonly TranscriptCue[] = [],
  frames?: readonly AudioSpeechFrame[],
): TranscriptCue[] {
  const parsed = parseAlignedResponse(response, durationMs, speech, frames);
  if (!parsed) return [];
  return parsed.candidates
    .filter((candidate) => !candidate.ambientHallucination)
    .map(({ startMs, endMs, text }) => ({ startMs, endMs, text }));
}

export function alignTranscriptCues(
  sentences: TranscriptCue[],
  response: unknown,
  durationMs: number,
  speech: TranscriptCue[] = [],
  frames?: readonly AudioSpeechFrame[],
): TranscriptCue[] {
  const parsed = parseAlignedResponse(response, durationMs, speech, frames);
  if (!parsed) return sentences;
  const { candidates, nonSpeechSpans } = parsed;
  const used = new Set<number>();
  return sentences.flatMap((sentence) => {
    const matchIndex = candidates.findIndex(
      (candidate, index) =>
        !used.has(index) &&
        normalizedText(candidate.text) === normalizedText(sentence.text) &&
        candidate.startMs < sentence.endMs &&
        candidate.endMs > sentence.startMs,
    );
    if (matchIndex >= 0) {
      used.add(matchIndex);
      const matched = candidates[matchIndex];
      if (matched.ambientHallucination) return [];
      if (!matched.validDtw) return [sentence];
      return [{ startMs: matched.startMs, endMs: matched.endMs, text: sentence.text }];
    }
    // 即使 ffmpeg 与 whisper-cli 对音效拼写略有差异（如 "Pfft!" vs "(blowing)" / "Pffft!"），
    // 只要同一时段无人声帧、无任何有效对白候选、且对齐器判定为非语音/低置信环境音，就一并过滤。
    if (frames && !hasSpeechInRange(frames, sentence.startMs, sentence.endMs)) {
      const overlapsConfidentSpeech = candidates.some(
        (candidate) =>
          !candidate.ambientHallucination &&
          candidate.startMs < sentence.endMs &&
          candidate.endMs > sentence.startMs,
      );
      const overlapsNonSpeech = nonSpeechSpans.some(
        (span) => span.startMs < sentence.endMs && span.endMs > sentence.startMs,
      );
      if (!overlapsConfidentSpeech && overlapsNonSpeech) return [];
    }
    return [sentence];
  });
}
