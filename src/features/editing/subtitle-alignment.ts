/** 用文字与音频的 DTW 对齐修正分句时间；环境声不参与单词匹配。 */
import type { TranscriptCue } from './subtitles';

interface AlignedSegment {
  text: string;
  tokens: { text: string; t_dtw: number }[];
}

function normalizedText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function alignTranscriptCues(
  sentences: TranscriptCue[],
  response: unknown,
  durationMs: number,
  speech: TranscriptCue[] = [],
): TranscriptCue[] {
  const segments = (response as { transcription?: AlignedSegment[] })?.transcription;
  if (!Array.isArray(segments)) return sentences;
  const candidates = segments.flatMap((segment) => {
    if (typeof segment.text !== 'string' || !Array.isArray(segment.tokens)) return [];
    const tokens = segment.tokens.filter(
      (token) => typeof token.text === 'string' && !token.text.startsWith('[_'),
    );
    // 关闭 Flash Attention 才能得到 DTW；-1 不能退回普通的插值单词时间。
    if (!tokens.length || tokens.some((token) => !Number.isFinite(token.t_dtw) || token.t_dtw < 0))
      return [];
    if (tokens.some((token, index) => index > 0 && token.t_dtw < tokens[index - 1].t_dtw))
      return [];
    const words = tokens.filter((token) => normalizedText(token.text));
    const firstWord = words[0];
    if (!firstWord) return [];
    const firstWordMs = firstWord.t_dtw * 10;
    const lastWordMs = words.at(-1)!.t_dtw * 10;
    // VAD 只有覆盖对应首/尾单词时才提供该端边界；命中中间音节不代表找到了整句。
    const onset = speech.find(
      (region) => region.startMs <= firstWordMs && region.endMs > firstWordMs,
    );
    const ending = speech.find(
      (region) => region.startMs <= lastWordMs && region.endMs > lastWordMs,
    );
    const startMs = Math.max(0, onset?.startMs ?? firstWordMs);
    const endMs = Math.min(durationMs, ending?.endMs ?? tokens.at(-1)!.t_dtw * 10);
    if (endMs <= startMs) return [];
    return [{ startMs, endMs, text: segment.text }];
  });
  const used = new Set<number>();
  return sentences.map((sentence) => {
    const matchIndex = candidates.findIndex(
      (candidate, index) =>
        !used.has(index) &&
        normalizedText(candidate.text) === normalizedText(sentence.text) &&
        candidate.startMs < sentence.endMs &&
        candidate.endMs > sentence.startMs,
    );
    if (matchIndex < 0) return sentence;
    used.add(matchIndex);
    return { ...candidates[matchIndex], text: sentence.text };
  });
}
