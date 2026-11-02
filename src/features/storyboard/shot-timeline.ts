/**
 * 分镜段时间线：动作说明（motionIntent）文字与镜头列表之间的转换和重排。
 *
 * 文字格式与宫格解析（panels.ts）一致：“00-02.5s：画面”开始一个镜头，续行并入该镜头；
 * “音效：”“剪辑保留：”“衔接：”是段落级的行，写回时放在所有镜头之后。
 * 编辑器只改列表，保存时写回文字，分镜规划、宫格和视频提示词继续读同一份文字。
 */

export interface TimelineShot {
  /** 只用于界面列表的稳定 key，不写入文字。 */
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface Timeline {
  shots: TimelineShot[];
  sfx: string;
  keep: string;
  transition: string;
}

/** 新插入镜头的默认时长。 */
export const NEW_SHOT_SECONDS = 2;
/** 移动分界线时每个镜头至少保留的时长。 */
const MIN_SHOT_SECONDS = 0.5;

const TIMED_LINE = /^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s\s*[：:]\s*(.*)$/;
const SFX_LINE = /^音效\s*[：:]\s*(.*)$/;
const KEEP_LINE = /^剪辑保留\s*[：:]\s*(.*)$/;
const TRANSITION_LINE = /^衔接\s*[：:]\s*(.*)$/;
const KEEP_RANGE = /^(\d+(?:\.\d+)?)\s*[-–~]\s*(\d+(?:\.\d+)?)\s*s$/;

let nextShotKey = 0;
const shotKey = () => `timeline-shot-${++nextShotKey}`;
const round = (value: number) => Math.round(value * 100) / 100;

/** 秒数写成两位整数，需要时带小数：0 → 00，2.5 → 02.5，12 → 12。 */
export function formatTimelineSeconds(value: number): string {
  const [whole, fraction] = String(round(value)).split('.');
  return `${whole.padStart(2, '0')}${fraction ? `.${fraction}` : ''}`;
}

export function parseTimeline(motionIntent: string, seconds: number): Timeline {
  const shots: TimelineShot[] = [];
  const leading: string[] = [];
  const sfx: string[] = [];
  let keep = '';
  let transition = '';
  for (const rawLine of motionIntent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const timed = TIMED_LINE.exec(line);
    if (timed) {
      shots.push({
        id: shotKey(),
        start: Number(timed[1]),
        end: Number(timed[2]),
        text: timed[3].trim(),
      });
      continue;
    }
    const sound = SFX_LINE.exec(line);
    const kept = KEEP_LINE.exec(line);
    const linked = TRANSITION_LINE.exec(line);
    if (sound) sfx.push(sound[1].trim());
    else if (kept) keep = kept[1].trim();
    else if (linked) transition = [transition, linked[1].trim()].filter(Boolean).join('；');
    else if (shots.length) {
      const current = shots.at(-1)!;
      current.text = [current.text, line].filter(Boolean).join('\n');
    } else leading.push(line);
  }
  // 没有时间行的旧内容整段作为一个镜头；第一个镜头前的说明并入第一个镜头，不丢文字。
  if (!shots.length)
    shots.push({ id: shotKey(), start: 0, end: round(seconds), text: leading.join('\n') });
  else if (leading.length) shots[0].text = [...leading, shots[0].text].filter(Boolean).join('\n');
  return { shots, sfx: sfx.join('；'), keep, transition };
}

export function serializeTimeline(timeline: Timeline): string {
  const lines = timeline.shots.map(
    (shot) =>
      `${formatTimelineSeconds(shot.start)}-${formatTimelineSeconds(shot.end)}s：${shot.text}`,
  );
  if (timeline.sfx.trim()) lines.push(`音效：${timeline.sfx.trim()}`);
  if (timeline.keep.trim()) lines.push(`剪辑保留：${timeline.keep.trim()}`);
  if (timeline.transition.trim()) lines.push(`衔接：${timeline.transition.trim()}`);
  return lines.join('\n');
}

/** 分镜段总时长等于最后一个镜头的结束时间。 */
export function timelineSeconds(timeline: Timeline): number {
  return round(timeline.shots.at(-1)?.end ?? 0);
}

/** 剪辑保留范围的结束时间随总时长平移；写法不是“00.5-08.5s”时保持原样。 */
function shiftKeepEnd(keep: string, delta: number): string {
  const range = KEEP_RANGE.exec(keep.trim());
  if (!range || !delta) return keep;
  return `${formatTimelineSeconds(Number(range[1]))}-${formatTimelineSeconds(Number(range[2]) + delta)}s`;
}

/** 从 index 开始的镜头整体平移 delta 秒。 */
function shiftFrom(shots: TimelineShot[], index: number, delta: number): TimelineShot[] {
  return shots.map((shot, position) =>
    position < index
      ? shot
      : { ...shot, start: round(shot.start + delta), end: round(shot.end + delta) },
  );
}

/** 改结束时间：本镜头变长或变短，后面的镜头保持各自时长整体顺延或前移。 */
export function setShotEnd(timeline: Timeline, index: number, end: number): Timeline {
  const shot = timeline.shots[index];
  if (!shot || !Number.isFinite(end)) return timeline;
  const nextEnd = round(Math.max(end, shot.start + MIN_SHOT_SECONDS));
  const delta = round(nextEnd - shot.end);
  if (!delta) return timeline;
  const shots = shiftFrom(timeline.shots, index + 1, delta);
  shots[index] = { ...shot, end: nextEnd };
  return { ...timeline, shots, keep: shiftKeepEnd(timeline.keep, delta) };
}

/**
 * 改开始时间：移动它和上一个镜头的分界线，两侧至少各留 0.5 秒，后面的镜头不动。
 * 第一个镜头固定从 0 开始。
 */
export function setShotStart(timeline: Timeline, index: number, start: number): Timeline {
  const shot = timeline.shots[index];
  const previous = timeline.shots[index - 1];
  if (!shot || !previous || !Number.isFinite(start)) return timeline;
  const boundary = round(
    Math.min(Math.max(start, previous.start + MIN_SHOT_SECONDS), shot.end - MIN_SHOT_SECONDS),
  );
  const shots = [...timeline.shots];
  shots[index - 1] = { ...previous, end: boundary };
  shots[index] = { ...shot, start: boundary };
  return { ...timeline, shots };
}

/** 按顺序从 0 起重新排时间，每个镜头保持自己的时长。 */
function resequence(shots: TimelineShot[]): TimelineShot[] {
  let cursor = 0;
  return shots.map((shot) => {
    const length = round(shot.end - shot.start);
    const placed = { ...shot, start: cursor, end: round(cursor + length) };
    cursor = placed.end;
    return placed;
  });
}

export function moveShot(timeline: Timeline, from: number, to: number): Timeline {
  if (from === to || !timeline.shots[from] || to < 0 || to >= timeline.shots.length)
    return timeline;
  const shots = [...timeline.shots];
  const [moved] = shots.splice(from, 1);
  shots.splice(to, 0, moved);
  return { ...timeline, shots: resequence(shots) };
}

/** 在 index 后插入一个空镜头，后面的镜头顺延。 */
export function insertShotAfter(timeline: Timeline, index: number): Timeline {
  const anchor = timeline.shots[index];
  if (!anchor) return timeline;
  const shots = shiftFrom(timeline.shots, index + 1, NEW_SHOT_SECONDS);
  shots.splice(index + 1, 0, {
    id: shotKey(),
    start: anchor.end,
    end: round(anchor.end + NEW_SHOT_SECONDS),
    text: '',
  });
  return { ...timeline, shots, keep: shiftKeepEnd(timeline.keep, NEW_SHOT_SECONDS) };
}

/** 删除镜头，后面的镜头前移；只剩一个镜头时保持不变。 */
export function removeShot(timeline: Timeline, index: number): Timeline {
  const shot = timeline.shots[index];
  if (!shot || timeline.shots.length <= 1) return timeline;
  const length = round(shot.end - shot.start);
  const shots = shiftFrom(timeline.shots, index + 1, -length).filter(
    (_item, position) => position !== index,
  );
  return { ...timeline, shots, keep: shiftKeepEnd(timeline.keep, -length) };
}
