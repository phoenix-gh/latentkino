import { expect, test } from 'vitest';
import { clipTransitionFilters } from '../../src/features/editing/transition-render';
import { transitionWindows } from '../../src/features/editing/transitions';
import type { EditClip } from '../../src/features/editing/types';

function clip(id: string, seconds: number, patch: Partial<EditClip> = {}): EditClip {
  return {
    id,
    sourceId: `s-${id}`,
    track: 'video',
    inUs: 0,
    outUs: seconds * 1e6,
    startUs: 0,
    volume: 1,
    ...patch,
  };
}

const size = { width: 1920, height: 1080 };

test('flash fades the clip before the seam to white and the clip after it in from white', () => {
  const [window] = transitionWindows([
    clip('a', 2, { transitionOut: { type: 'flash', durationUs: 400_000 } }),
    clip('b', 2),
  ]);
  const before = clipTransitionFilters({ after: window, lengthSeconds: 2, fps: 24, ...size });
  const after = clipTransitionFilters({ before: window, lengthSeconds: 2, fps: 24, ...size });
  expect(before.video).toBe(',fade=t=out:st=1.8:d=0.2:color=white');
  expect(after.video).toBe(',fade=t=in:st=0:d=0.2:color=white');
  // 有转场的接缝两侧原声各淡入淡出 30 毫秒，避免爆音。
  expect(before.audio).toBe(',afade=t=out:st=1.97:d=0.03');
  expect(after.audio).toBe(',afade=t=in:st=0:d=0.03');
});

test('dip uses black and zoom scales and crops back to the frame size', () => {
  const [dip] = transitionWindows([
    clip('a', 2, { transitionOut: { type: 'dip', durationUs: 400_000 } }),
    clip('b', 2),
  ]);
  expect(clipTransitionFilters({ after: dip, lengthSeconds: 2, fps: 24, ...size }).video).toContain(
    'color=black',
  );
  const [zoom] = transitionWindows([
    clip('a', 2, { transitionOut: { type: 'zoom', durationUs: 400_000 } }),
    clip('b', 2),
  ]);
  const video = clipTransitionFilters({ after: zoom, lengthSeconds: 2, fps: 24, ...size }).video;
  // 以画面中心放大，输出尺寸固定为成片尺寸，与预览一致。
  expect(video).toContain('zoompan=');
  expect(video).toContain("x='iw/2-iw/zoom/2'");
  expect(video).toContain('s=1920x1080');
});

test('clips without transitions get no extra filters', () => {
  expect(clipTransitionFilters({ lengthSeconds: 2, fps: 24, ...size })).toEqual({
    video: '',
    audio: '',
  });
});
