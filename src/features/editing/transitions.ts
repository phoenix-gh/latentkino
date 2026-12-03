/**
 * 转场的时间规则：转场挂在 V1 片段尾部，作用在它与下一个片段的接缝上。
 * 不重叠：前一段最后半程、后一段开头半程做效果，片段位置和成片时长都不变。
 * 节目监视器预览和导出都按这里算出的窗口，保证两边一致。
 */
import {
  clipLengthUs,
  positionedClips,
  type EditClip,
  type TransitionSound,
  type TransitionType,
} from './types';
import type { GraphicMotion } from './graphic-motion';

export const TRANSITION_DEFAULTS: Record<
  TransitionType,
  { label: string; short: string; durationUs: number }
> = {
  flash: { label: '闪白', short: '白', durationUs: 300_000 },
  dip: { label: '黑场', short: '黑', durationUs: 500_000 },
  zoom: { label: '推近', short: '推', durationUs: 300_000 },
  dissolve: { label: '叠化', short: '叠', durationUs: 500_000 },
  slide: { label: '滑动', short: '滑', durationUs: 400_000 },
  wipe: { label: '擦除', short: '擦', durationUs: 400_000 },
  motion: { label: '动效', short: '动', durationUs: 800_000 },
};

/** 画面融合类转场：导出走 FFmpeg xfade（两端补帧保总时长不变），预览双槽位同步过渡。 */
export function isBlendTransition(type: TransitionType): type is 'dissolve' | 'slide' | 'wipe' {
  return type === 'dissolve' || type === 'slide' || type === 'wipe';
}

export const TRANSITION_SOUNDS: Record<TransitionSound, { label: string }> = {
  whoosh: { label: '嗖' },
  ding: { label: '叮' },
};

export const MIN_TRANSITION_US = 100_000;
export const MAX_TRANSITION_US = 3_000_000;
// 推近转场在接缝处放大到的倍数。
export const ZOOM_SCALE = 1.15;
// 音效在接缝前多久开始，让声音的高潮落在切换的瞬间。
export const SOUND_LEAD_US = 150_000;
export const DEFAULT_SOUND_VOLUME = 0.6;

export interface TransitionWindow {
  clipId: string;
  type: TransitionType;
  /** 接缝在时间轴上的时刻。 */
  atUs: number;
  /** 接缝前、后实际做效果的长度（短片段会缩短）。 */
  beforeUs: number;
  afterUs: number;
  sound?: TransitionSound;
  soundVolume: number;
  motion?: GraphicMotion;
  posterFileId?: string;
}

/** V1 上每个转场的窗口，按时间顺序。每侧半程不超过该侧片段长度的一半，两侧转场不会叠在一起。 */
export function transitionWindows(clips: EditClip[]): TransitionWindow[] {
  const main = positionedClips(clips).filter((clip) => clip.track === 'video');
  const windows: TransitionWindow[] = [];
  for (const [index, clip] of main.entries()) {
    const transition = clip.transitionOut;
    if (!transition) continue;
    const next = main[index + 1];
    const lengthUs = clipLengthUs(clip);
    const halfUs = transition.durationUs / 2;
    const window: TransitionWindow = {
      clipId: clip.id,
      type: transition.type,
      atUs: clip.startUs + lengthUs,
      beforeUs: Math.round(Math.min(halfUs, lengthUs / 2)),
      afterUs: next ? Math.round(Math.min(halfUs, clipLengthUs(next) / 2)) : 0,
      soundVolume: transition.soundVolume ?? DEFAULT_SOUND_VOLUME,
    };
    if (transition.sound) window.sound = transition.sound;
    if (transition.motion) window.motion = transition.motion;
    if (transition.posterFileId) window.posterFileId = transition.posterFileId;
    windows.push(window);
  }
  return windows;
}

/** 0 到 1：时刻离接缝越近越接近 1；不在窗口内时为 0。 */
function strengthAt(window: TransitionWindow, timeUs: number) {
  if (timeUs <= window.atUs) {
    if (!window.beforeUs || timeUs < window.atUs - window.beforeUs) return 0;
    return 1 - (window.atUs - timeUs) / window.beforeUs;
  }
  if (!window.afterUs || timeUs > window.atUs + window.afterUs) return 0;
  return 1 - (timeUs - window.atUs) / window.afterUs;
}

/** 某时刻的画面效果：闪白、黑场是一层颜色的透明度，推近是画面缩放；动效与画面融合转场另行处理。 */
export function transitionEffectAt(
  windows: TransitionWindow[],
  timeUs: number,
): { color?: 'white' | 'black'; opacity: number; scale: number } {
  for (const window of windows) {
    if (window.type === 'motion' || isBlendTransition(window.type)) continue;
    const strength = strengthAt(window, timeUs);
    if (strength <= 0) continue;
    const rounded = Math.round(strength * 1000) / 1000;
    if (window.type === 'zoom') return { opacity: 0, scale: 1 + (ZOOM_SCALE - 1) * rounded };
    return { color: window.type === 'flash' ? 'white' : 'black', opacity: rounded, scale: 1 };
  }
  return { opacity: 0, scale: 1 };
}

/** 返回当前时刻正在进行的画面融合转场（叠化 / 滑动 / 擦除）及进度（0–1）。 */
export function activeBlendTransitionAt(windows: TransitionWindow[], timeUs: number) {
  for (const window of windows) {
    if (!isBlendTransition(window.type)) continue;
    const totalUs = window.beforeUs + window.afterUs;
    if (totalUs <= 0 || window.afterUs <= 0) continue;
    const startUs = window.atUs - window.beforeUs;
    const endUs = window.atUs + window.afterUs;
    if (timeUs >= startUs && timeUs < endUs) {
      return {
        window,
        type: window.type,
        progress: Math.min(1, Math.max(0, (timeUs - startUs) / totalUs)),
      };
    }
  }
  return undefined;
}

/** 返回当前时刻正在播放的动态过场窗口及其局部偏移时刻（微秒）。 */
export function activeMotionTransitionAt(windows: TransitionWindow[], timeUs: number) {
  for (const window of windows) {
    if (window.type !== 'motion' || !window.motion) continue;
    const startUs = window.atUs - window.beforeUs;
    const endUs = window.atUs + window.afterUs;
    if (timeUs >= startUs && timeUs < endUs) {
      return {
        window,
        startUs,
        endUs,
        localUs: Math.max(0, timeUs - startUs),
      };
    }
  }
  return undefined;
}
