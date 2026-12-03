import { describe, expect, test } from 'vitest';
import {
  activeBlendTransitionAt,
  isBlendTransition,
  transitionEffectAt,
  transitionWindows,
} from '../../src/features/editing/transitions';
import { moveClipToTrack } from '../../src/features/editing/timeline-tracks';
import { withoutNoteClips } from '../../src/features/editing/note-clips';
import type { EditClip, EditDocument } from '../../src/features/editing/types';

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

const flash = { type: 'flash' as const, durationUs: 400_000 };

describe('transitionWindows', () => {
  test('a transition sits on the seam with half on each side', () => {
    const windows = transitionWindows([clip('a', 2, { transitionOut: flash }), clip('b', 2)]);
    expect(windows).toEqual([
      {
        clipId: 'a',
        type: 'flash',
        atUs: 2_000_000,
        beforeUs: 200_000,
        afterUs: 200_000,
        soundVolume: 0.6,
      },
    ]);
  });

  test('short clips shrink the halves to at most half their length', () => {
    const windows = transitionWindows([
      clip('a', 1, { transitionOut: { type: 'dip', durationUs: 1_000_000 } }),
      clip('short', 0.2, { transitionOut: { type: 'dip', durationUs: 1_000_000 } }),
      clip('c', 1),
    ]);
    expect(windows[0].afterUs).toBe(100_000);
    expect(windows[1].beforeUs).toBe(100_000);
  });

  test('the last clip only fades out', () => {
    const [window] = transitionWindows([clip('a', 2, { transitionOut: flash })]);
    expect(window).toMatchObject({ atUs: 2_000_000, beforeUs: 200_000, afterUs: 0 });
  });

  test('clips on upper tracks and audio tracks are ignored', () => {
    expect(
      transitionWindows([clip('a', 2), clip('o', 2, { track: 'video2', transitionOut: flash })]),
    ).toEqual([]);
  });
});

describe('transitionEffectAt', () => {
  const windows = transitionWindows([clip('a', 2, { transitionOut: flash }), clip('b', 2)]);

  test('flash brightens towards the seam and fades back after it', () => {
    expect(transitionEffectAt(windows, 1_700_000)).toEqual({ opacity: 0, scale: 1 });
    expect(transitionEffectAt(windows, 1_900_000)).toEqual({
      color: 'white',
      opacity: 0.5,
      scale: 1,
    });
    expect(transitionEffectAt(windows, 2_000_000).opacity).toBe(1);
    expect(transitionEffectAt(windows, 2_100_000).opacity).toBe(0.5);
    expect(transitionEffectAt(windows, 2_300_000).opacity).toBe(0);
  });

  test('zoom scales up to the seam and back down after it', () => {
    const zoom = transitionWindows([
      clip('a', 2, { transitionOut: { type: 'zoom', durationUs: 400_000 } }),
      clip('b', 2),
    ]);
    expect(transitionEffectAt(zoom, 2_000_000)).toEqual({ opacity: 0, scale: 1.15 });
    expect(transitionEffectAt(zoom, 1_900_000).scale).toBeCloseTo(1.075);
    expect(transitionEffectAt(zoom, 2_100_000).scale).toBeCloseTo(1.075);
  });

  test('blend transitions (dissolve/slide/wipe) compute linear progress across the seam without color overlay', () => {
    expect(isBlendTransition('dissolve')).toBe(true);
    expect(isBlendTransition('slide')).toBe(true);
    expect(isBlendTransition('wipe')).toBe(true);
    expect(isBlendTransition('flash')).toBe(false);

    const dissolve = transitionWindows([
      clip('a', 2, { transitionOut: { type: 'dissolve', durationUs: 400_000 } }),
      clip('b', 2),
    ]);
    expect(transitionEffectAt(dissolve, 2_000_000)).toEqual({ opacity: 0, scale: 1 });
    expect(activeBlendTransitionAt(dissolve, 1_799_999)).toBeUndefined();
    expect(activeBlendTransitionAt(dissolve, 1_800_000)?.progress).toBeCloseTo(0);
    expect(activeBlendTransitionAt(dissolve, 2_000_000)?.progress).toBeCloseTo(0.5);
    expect(activeBlendTransitionAt(dissolve, 2_100_000)?.progress).toBeCloseTo(0.75);
    expect(activeBlendTransitionAt(dissolve, 2_200_000)).toBeUndefined();
  });
});

describe('editing operations keep transitions sensible', () => {
  test('moving a clip to V2 drops its transition', () => {
    const moved = moveClipToTrack(
      { clips: [clip('a', 2, { transitionOut: flash }), clip('b', 2)], videoTrackCount: 2 },
      'a',
      'video2',
      [
        { id: 's-a', kind: 'video' },
        { id: 's-b', kind: 'video' },
      ],
    );
    expect(moved?.find((item) => item.id === 'a')?.transitionOut).toBeUndefined();
  });

  test('a transition on a placeholder block goes away with it on export', () => {
    const doc = {
      clips: [
        clip('a', 2),
        clip('note', 1, {
          sourceId: '',
          note: { kind: '冷开场', title: '', hint: '' },
          transitionOut: flash,
        }),
        clip('b', 2),
      ],
    } as unknown as EditDocument;
    expect(transitionWindows(withoutNoteClips(doc).clips)).toEqual([]);
  });
});
