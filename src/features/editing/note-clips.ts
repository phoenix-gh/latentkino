/**
 * V1 上的剪辑占位块：没有素材，只提醒设计里有这么一个环节（如冷开场）。
 * 这里负责创建占位块、按建议位置排到 V1，以及导出时去掉占位块。
 */
import {
  clipLengthUs,
  positionedClips,
  type EditClip,
  type EditDocument,
  type EditNote,
} from './types';

// 占位块时长范围：太短在时间轴上看不见，太长不像一个剪辑片段。
export const MIN_NOTE_US = 500_000;
export const MAX_NOTE_US = 10_000_000;

export function isNoteClip(clip: Pick<EditClip, 'note'>): boolean {
  return !!clip.note;
}

export function clampNoteDuration(durationUs: number) {
  return Math.min(MAX_NOTE_US, Math.max(MIN_NOTE_US, Math.round(durationUs)));
}

/** 用占位的说明和建议时长创建 V1 占位块（复制一份说明，与素材栏的占位互不影响）。 */
export function noteClip(note: EditNote): EditClip {
  return {
    id: crypto.randomUUID(),
    sourceId: '',
    track: 'video',
    inUs: 0,
    outUs: clampNoteDuration(note.durationUs),
    startUs: 0,
    volume: 1,
    note: { kind: note.kind, title: note.title, hint: note.hint },
  };
}

/** 按建议位置创建占位块：start 按顺序排在 V1 最前面，end 排在最后，none 不放。 */
export function placeNotesBySuggestion(clips: EditClip[], notes: EditNote[]): EditClip[] {
  const video = clips.filter((clip) => clip.track === 'video');
  const others = clips.filter((clip) => clip.track !== 'video');
  const head = notes.filter((note) => note.placement === 'start').map(noteClip);
  const tail = notes.filter((note) => note.placement === 'end').map(noteClip);
  return positionedClips([...head, ...video, ...tail, ...others]);
}

/**
 * 导出时去掉占位块。V1 首尾相接，去掉占位块后它之后的画面前移，
 * 所以在占位块之后开始的字幕、图文、上层视频和音轨片段也前移，保持与画面对齐；
 * 在占位块之前开始的（如从头铺到尾的配乐）不动，在占位块里开始的移到占位块起点。
 */
export function withoutNoteClips(doc: EditDocument): EditDocument {
  const clips = positionedClips(doc.clips);
  const gaps = clips
    .filter((clip) => clip.track === 'video' && isNoteClip(clip))
    .map((clip) => ({ startUs: clip.startUs, lengthUs: clipLengthUs(clip) }));
  if (!gaps.length) return doc;
  const moveTime = (timeUs: number) => {
    let shift = 0;
    for (const gap of gaps) {
      if (timeUs >= gap.startUs + gap.lengthUs) shift += gap.lengthUs;
      else if (timeUs > gap.startUs) shift += timeUs - gap.startUs;
    }
    return timeUs - shift;
  };
  const kept = clips
    .filter((clip) => !isNoteClip(clip))
    .map((clip) => (clip.track === 'video' ? clip : { ...clip, startUs: moveTime(clip.startUs) }));
  const moveRange = <T extends { startUs: number; endUs: number }>(item: T): T => {
    const startUs = moveTime(item.startUs);
    return { ...item, startUs, endUs: startUs + item.endUs - item.startUs };
  };
  return {
    ...doc,
    clips: positionedClips(kept),
    ...(doc.subtitles ? { subtitles: doc.subtitles.map(moveRange) } : {}),
    ...(doc.graphics ? { graphics: doc.graphics.map(moveRange) } : {}),
  };
}
