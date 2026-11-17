/**
 * 长片段的环境声可能让 Whisper 漏掉末尾短台词。整段没有有效台词时，用重叠短窗重试，
 * 把窗口时间还原为片段时间，并合并窗口交界处重复识别的同一句话。
 */
import type { TranscriptCue } from './subtitles';

const WINDOW_MS = 6000;
const OVERLAP_MS = 1000;

export async function transcribeWithRecovery(
  durationMs: number,
  recognize: (startMs: number, endMs: number) => Promise<TranscriptCue[]>,
): Promise<TranscriptCue[]> {
  const full = await recognize(0, durationMs);
  if (full.length || durationMs <= WINDOW_MS) return full;
  const recovered: TranscriptCue[] = [];
  for (let startMs = 0; startMs < durationMs; startMs += WINDOW_MS - OVERLAP_MS) {
    const endMs = Math.min(startMs + WINDOW_MS, durationMs);
    const cues = await recognize(startMs, endMs);
    for (const cue of cues) {
      const placed = {
        startMs: startMs + Math.max(0, cue.startMs),
        endMs: Math.min(endMs, startMs + cue.endMs),
        text: cue.text,
      };
      if (placed.endMs <= placed.startMs) continue;
      const duplicateIndex = recovered.findIndex(
        (previous) =>
          previous.startMs < placed.endMs &&
          placed.startMs < previous.endMs &&
          samePhrase(previous.text, placed.text),
      );
      if (duplicateIndex < 0) recovered.push(placed);
      else if (
        normalizedWords(placed.text).length > normalizedWords(recovered[duplicateIndex].text).length
      )
        recovered[duplicateIndex] = placed;
    }
    if (endMs === durationMs) break;
  }
  return recovered.sort((first, second) => first.startMs - second.startMs);
}

function normalizedWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function samePhrase(first: string, second: string): boolean {
  const firstWords = ` ${normalizedWords(first)} `;
  const secondWords = ` ${normalizedWords(second)} `;
  return firstWords.includes(secondWords) || secondWords.includes(firstWords);
}
