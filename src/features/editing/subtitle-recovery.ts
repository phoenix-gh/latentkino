/**
 * 长片段的环境声、吹气或笑声可能让 Whisper 漏掉整段或中间空隙里的短台词：
 * 1. 整段没有有效台词时，用重叠短窗重试，并合并窗口交界处重复识别的同一句话。
 * 2. 已有部分台词但存在较长未覆盖空隙时，找出空隙范围，配合活跃音频段做局部补识并去重合并。
 */
import { MIN_SUBTITLE_US, type TranscriptCue } from './subtitles';
import type { TimeRangeMs } from './speech-regions';

const WINDOW_MS = 6000;
const OVERLAP_MS = 1000;
// 小于 2.2 秒的句间停顿多为正常换气；更长的空白再检查是否漏掉了台词。
const MIN_RECOVERY_GAP_MS = 2200;
// 与相邻已有台词留出安全边距，避免相邻词首尾音节渗进空隙窗口被拆成残句。
const GAP_EDGE_MARGIN_MS = 200;
const NEARBY_DUPLICATE_MS = 500;
const MIN_CUE_MS = MIN_SUBTITLE_US / 1000;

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

/**
 * 找出片段内未被已有台词覆盖、且长度达到补识阈值的空隙。
 * 与相邻已有台词接壤的一侧收进 200ms 安全边距，防止把下一句的开头音节切进空隙。
 */
export function findUncoveredGaps(
  cues: readonly TranscriptCue[],
  durationMs: number,
): TimeRangeMs[] {
  if (durationMs < MIN_RECOVERY_GAP_MS) return [];
  const sorted = [...cues].sort((first, second) => first.startMs - second.startMs);
  const rawGaps: TimeRangeMs[] = [];
  let cursor = 0;
  for (const cue of sorted) {
    const startMs = Math.max(0, cue.startMs);
    const endMs = Math.min(durationMs, cue.endMs);
    if (startMs - cursor >= MIN_RECOVERY_GAP_MS) {
      rawGaps.push({ startMs: cursor, endMs: startMs });
    }
    cursor = Math.max(cursor, endMs);
  }
  if (durationMs - cursor >= MIN_RECOVERY_GAP_MS) {
    rawGaps.push({ startMs: cursor, endMs: durationMs });
  }
  return rawGaps
    .map((gap) => ({
      startMs: gap.startMs > 0 ? gap.startMs + GAP_EDGE_MARGIN_MS : 0,
      endMs: gap.endMs < durationMs ? gap.endMs - GAP_EDGE_MARGIN_MS : durationMs,
    }))
    .filter((gap) => gap.endMs - gap.startMs >= MIN_CUE_MS);
}

/** 把空隙补识出的台词合并进已有结果：跳过过短、与已有台词重叠或贴边重复的句子。 */
export function mergeRecoveredCues(
  existing: readonly TranscriptCue[],
  recovered: readonly TranscriptCue[],
): TranscriptCue[] {
  const accepted: TranscriptCue[] = [];
  for (const candidate of recovered) {
    if (candidate.endMs - candidate.startMs < MIN_CUE_MS) continue;
    const conflictsWithExisting = existing.some(
      (cue) =>
        (cue.startMs < candidate.endMs && candidate.startMs < cue.endMs) ||
        (cue.startMs - NEARBY_DUPLICATE_MS < candidate.endMs &&
          candidate.startMs < cue.endMs + NEARBY_DUPLICATE_MS &&
          samePhrase(cue.text, candidate.text)),
    );
    if (conflictsWithExisting) continue;
    const duplicateIndex = accepted.findIndex(
      (previous) =>
        previous.startMs < candidate.endMs &&
        candidate.startMs < previous.endMs &&
        samePhrase(previous.text, candidate.text),
    );
    if (duplicateIndex < 0) {
      accepted.push(candidate);
    } else if (
      normalizedWords(candidate.text).length > normalizedWords(accepted[duplicateIndex].text).length
    ) {
      accepted[duplicateIndex] = candidate;
    }
  }
  return [...existing, ...accepted].sort((first, second) => first.startMs - second.startMs);
}

function normalizedWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function samePhrase(first: string, second: string): boolean {
  const firstNormalized = normalizedWords(first);
  const secondNormalized = normalizedWords(second);
  if (!firstNormalized || !secondNormalized) return false;
  const firstWords = ` ${firstNormalized} `;
  const secondWords = ` ${secondNormalized} `;
  return firstWords.includes(secondWords) || secondWords.includes(firstWords);
}
