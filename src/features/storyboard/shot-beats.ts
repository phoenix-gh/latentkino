/**
 * 分镜段的镜头列表：插入、删除、移动、改时间与校验。
 *
 * 镜头时间从 0 开始首尾相接，最后一个镜头的结束时间就是分镜段时长。
 * 关键帧挂在镜头上，随镜头 id 移动；首帧标记只在第一个镜头上有效，
 * 每次改动都经 normalizeBeats 规整，移到后面的镜头自动取消首帧。
 */
import type { ShotBeat } from './types';

/** 新插入镜头的默认时长。 */
export const NEW_BEAT_SECONDS = 2;
/** 拖动时间时每个镜头至少保留的时长。 */
const MIN_BEAT_SECONDS = 0.5;
const TOLERANCE = 0.01;

const round = (value: number) => Math.round(value * 100) / 100;

/** 秒数写成两位整数，需要时带小数：0 → 00，2.5 → 02.5，12 → 12。 */
export function formatTimelineSeconds(value: number): string {
  const [whole, fraction] = String(round(value)).split('.');
  return `${whole.padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
}

/** 分镜段总时长等于最后一个镜头的结束时间。 */
export function beatsSeconds(beats: ShotBeat[]): number {
  return round(beats.at(-1)?.end ?? 0);
}

/** 按顺序从 0 起重排时间（各镜头保持自己的时长），并清掉非第一个镜头的首帧标记。 */
export function normalizeBeats(beats: ShotBeat[]): ShotBeat[] {
  let cursor = 0;
  return beats.map((beat, index) => {
    const length = round(beat.end - beat.start);
    const placed: ShotBeat = { ...beat, start: cursor, end: round(cursor + length) };
    cursor = placed.end;
    if (index > 0 && placed.keyframe?.isFirstFrame)
      placed.keyframe = { ...placed.keyframe, isFirstFrame: false };
    return placed;
  });
}

/** 在 index 后插入一个空镜头；index 为 -1 时插到最前。 */
export function insertBeatAfter(
  beats: ShotBeat[],
  index: number,
  createId: () => string,
): ShotBeat[] {
  if (index < -1 || index >= beats.length) return beats;
  const inserted: ShotBeat = { id: createId(), start: 0, end: NEW_BEAT_SECONDS, text: '' };
  const next = [...beats];
  next.splice(index + 1, 0, inserted);
  return normalizeBeats(next);
}

/** 删除镜头，后面的镜头前移；只剩一个镜头时保持不变。 */
export function removeBeat(beats: ShotBeat[], index: number): ShotBeat[] {
  if (!beats[index] || beats.length <= 1) return beats;
  return normalizeBeats(beats.filter((_beat, position) => position !== index));
}

export function moveBeat(beats: ShotBeat[], from: number, to: number): ShotBeat[] {
  if (from === to || !beats[from] || to < 0 || to >= beats.length) return beats;
  const next = [...beats];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return normalizeBeats(next);
}

/** 改结束时间：本镜头变长或变短，后面的镜头保持各自时长整体顺延或前移。 */
export function setBeatEnd(beats: ShotBeat[], index: number, end: number): ShotBeat[] {
  const beat = beats[index];
  if (!beat || !Number.isFinite(end)) return beats;
  const next = [...beats];
  next[index] = { ...beat, end: round(Math.max(end, beat.start + MIN_BEAT_SECONDS)) };
  return normalizeBeats(next);
}

/** 改分镜段总时长：只移动最后一个镜头的结束时间，其他镜头不动。 */
export function withTotalSeconds(beats: ShotBeat[], seconds: number): ShotBeat[] {
  if (!beats.length) return beats;
  return setBeatEnd(beats, beats.length - 1, seconds);
}

/**
 * 改开始时间：移动它和上一个镜头的分界线，两侧至少各留 0.5 秒，后面的镜头不动。
 * 第一个镜头固定从 0 开始。
 */
export function setBeatStart(beats: ShotBeat[], index: number, start: number): ShotBeat[] {
  const beat = beats[index];
  const previous = beats[index - 1];
  if (!beat || !previous || !Number.isFinite(start)) return beats;
  const boundary = round(
    Math.min(Math.max(start, previous.start + MIN_BEAT_SECONDS), beat.end - MIN_BEAT_SECONDS),
  );
  const next = [...beats];
  next[index - 1] = { ...previous, end: boundary };
  next[index] = { ...beat, start: boundary };
  return next;
}

/** 镜头列表不合法时返回原因；保存和规划导入都用它校验。 */
export function beatsIssue(beats: ShotBeat[], seconds: number): string | undefined {
  if (!beats.length) return '分镜段至少需要一个镜头。';
  if (Math.abs(beats[0].start) > TOLERANCE) return '第一个镜头需要从 0 秒开始。';
  for (const [index, beat] of beats.entries()) {
    if (index > 0 && Math.abs(beat.start - beats[index - 1].end) > TOLERANCE)
      return `第 ${index + 1} 个镜头需要与上一个镜头首尾相接。`;
    if (beat.end - beat.start <= TOLERANCE) return `第 ${index + 1} 个镜头的时长需要大于 0 秒。`;
  }
  if (Math.abs(beatsSeconds(beats) - seconds) > TOLERANCE)
    return `镜头时间到 ${formatTimelineSeconds(beatsSeconds(beats))} 秒结束，分镜段时长为 ${round(seconds)} 秒。`;
  return undefined;
}

/**
 * 镜头列表写成模型阅读的时间线文字：每个镜头一行，声音已写在镜头文字里。
 * text 负责把 @ 引用转成模型可读的写法。
 */
export function beatsToTimelineText(beats: ShotBeat[], text: (value: string) => string): string {
  return beats
    .flatMap((beat) => {
      const line = `${formatTimelineSeconds(beat.start)}-${formatTimelineSeconds(beat.end)}s：${text(beat.text)}`;
      return [line];
    })
    .join('\n');
}
