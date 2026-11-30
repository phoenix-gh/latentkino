// 整片监视器实时播放的时间规则：任一时刻每条轨道在播哪个片段、播到素材的哪个位置，
// 以及下一段要预加载的片段。规则与导出一致：成片时长取 V1 与上层片段的最晚结束，
// 上层视频轨按 V3 > V2 > V1 盖住下层，同一轨道重叠时以后开始的片段为准。
import {
  clipLengthUs,
  clipSourceUs,
  positionedClips,
  programDuration,
  type EditClip,
  type EditTrack,
} from './types';

export interface ActiveClip {
  clip: EditClip;
  // 该时刻对应的素材内时间（微秒）。
  sourceUs: number;
}

export type ActiveClips = Partial<Record<EditTrack, ActiveClip>>;

// 由上到下的视频轨，第一个有片段的轨道就是可见画面。
const VISIBLE_ORDER: EditTrack[] = ['video3', 'video2', 'video'];

/** timeUs 时刻各轨道正在播放的片段；区间左闭右开，到成片结尾（V1 时长）返回空。 */
export function activeClipsAt(clips: EditClip[], timeUs: number): ActiveClips {
  const active: ActiveClips = {};
  if (timeUs < 0 || timeUs >= programDuration(clips)) return active;
  for (const clip of positionedClips(clips)) {
    // 剪辑占位块没有素材，这段时间 V1 是黑场（监视器另外显示提示）。
    if (clip.note) continue;
    const lengthUs = clipLengthUs(clip);
    const inside = timeUs >= clip.startUs && timeUs < clip.startUs + lengthUs;
    if (!inside) continue;
    const current = active[clip.track];
    // 重叠时后开始的片段覆盖先开始的，与导出的叠加顺序一致。
    if (current && current.clip.startUs > clip.startUs) continue;
    active[clip.track] = { clip, sourceUs: clipSourceUs(clip, timeUs - clip.startUs) };
  }
  return active;
}

/** 该轨道在 timeUs 之后最先开始的片段，供另一个播放器提前加载。 */
export function nextClipAfter(
  clips: EditClip[],
  track: EditTrack,
  timeUs: number,
): EditClip | undefined {
  const upcoming = positionedClips(clips)
    .filter((clip) => clip.track === track && !clip.note && clip.startUs > timeUs)
    .sort((left, right) => left.startUs - right.startUs);
  return upcoming[0];
}

/** 当前显示画面的视频轨；所有可视视频轨都没有片段时为 undefined（黑屏）。 */
export function visibleVideoTrack(
  active: ActiveClips,
  hiddenTracks?: readonly string[],
): EditTrack | undefined {
  return VISIBLE_ORDER.find((track) => !hiddenTracks?.includes(track) && active[track]);
}

/**
 * 监视器预览用的有效时刻：播放头停在成片结尾时夹到最后一帧起点，
 * 让视频、字幕、图文和遮罩底色在结尾都能显示最后一帧而不是因为左闭右开区间一起消失。
 * 中间切点不受影响，仍保持 [startUs, endUs) 左闭右开。
 */
export function programDisplayTimeUs(timeUs: number, durationUs: number, fps: number): number {
  if (durationUs <= 0) return 0;
  const frameUs = fps > 0 ? 1e6 / fps : 0;
  return Math.max(0, Math.min(timeUs, durationUs - frameUs));
}
