import { describe, expect, test } from 'vitest';
import {
  isNoteClip,
  noteClip,
  placeNotesBySuggestion,
  withoutNoteClips,
} from '../../src/features/editing/note-clips';
import { replaceClipRange } from '../../src/features/editing/source-library';
import { applyTimelineMove, moveClipToTrack } from '../../src/features/editing/timeline-tracks';
import type { EditClip, EditDocument, EditNote } from '../../src/features/editing/types';

function note(id: string, placement: EditNote['placement'], seconds = 2): EditNote {
  return {
    id,
    kind: '冷开场',
    title: `标题 ${id}`,
    hint: `提示 ${id}`,
    placement,
    durationUs: seconds * 1e6,
    suggestions: [],
  };
}

function clip(
  id: string,
  seconds: number,
  track: EditClip['track'] = 'video',
  startUs = 0,
): EditClip {
  return { id, sourceId: `s-${id}`, track, inUs: 0, outUs: seconds * 1e6, startUs, volume: 1 };
}

describe('note clips', () => {
  test('a note becomes a V1 clip without a source', () => {
    const made = noteClip(note('a', 'start'));
    expect(made).toMatchObject({
      sourceId: '',
      track: 'video',
      inUs: 0,
      outUs: 2e6,
      note: { kind: '冷开场', title: '标题 a', hint: '提示 a' },
    });
    expect(isNoteClip(made)).toBe(true);
    expect(isNoteClip(clip('x', 1))).toBe(false);
  });

  test('suggested placement puts start notes first in order and end notes last', () => {
    const clips = [clip('main', 5), clip('music', 5, 'music')];
    const placed = placeNotesBySuggestion(clips, [
      note('a', 'start'),
      note('b', 'end'),
      note('c', 'start'),
      note('d', 'none'),
    ]);
    const video = placed.filter((item) => item.track === 'video');
    expect(video.map((item) => item.note?.title ?? item.id)).toEqual([
      '标题 a',
      '标题 c',
      'main',
      '标题 b',
    ]);
    expect(video.map((item) => item.startUs)).toEqual([0, 2e6, 4e6, 9e6]);
    expect(placed.find((item) => item.track === 'music')).toBeDefined();
  });

  test('replacing a note clip with a source range drops the note', () => {
    const made = noteClip(note('a', 'start'));
    const [replaced] = replaceClipRange([made], made.id, {
      sourceId: 'src',
      inUs: 1e5,
      outUs: 9e5,
    });
    expect(replaced).toEqual({ ...made, sourceId: 'src', inUs: 1e5, outUs: 9e5, note: undefined });
    expect(isNoteClip(replaced)).toBe(false);
  });

  test('removing note clips pulls later items earlier and leaves spanning ones', () => {
    const placeholder = noteClip(note('a', 'none'));
    const doc = {
      clips: [
        clip('first', 3),
        placeholder,
        clip('second', 5),
        clip('music', 10, 'music', 0),
        clip('sfx', 1, 'sfx', 6e6),
        clip('overlay', 1, 'video2', 2e6),
      ],
      subtitles: [
        { id: 'before', startUs: 1e6, endUs: 2e6, text: 'a' },
        { id: 'after', startUs: 6e6, endUs: 7e6, text: 'b' },
      ],
      graphics: [{ id: 'g', startUs: 5e6, endUs: 6e6, lines: [] }],
    } as unknown as EditDocument;
    const result = withoutNoteClips(doc);
    expect(result.clips.some(isNoteClip)).toBe(false);
    const byId = new Map(result.clips.map((item) => [item.id, item]));
    expect(byId.get('second')?.startUs).toBe(3e6);
    expect(byId.get('music')?.startUs).toBe(0);
    expect(byId.get('sfx')?.startUs).toBe(4e6);
    expect(byId.get('overlay')?.startUs).toBe(2e6);
    expect(result.subtitles?.map((item) => [item.startUs, item.endUs])).toEqual([
      [1e6, 2e6],
      [4e6, 5e6],
    ]);
    expect(result.graphics?.map((item) => [item.startUs, item.endUs])).toEqual([[3e6, 4e6]]);
  });
});

describe('note clips on the timeline', () => {
  const sources = [{ id: 's-main', kind: 'video' as const }];
  const placeholder = { ...noteClip(note('a', 'start')), id: 'note' };
  const mainClip = { ...clip('main', 3), sourceId: 's-main' };

  test('dragging keeps working with a placeholder on V1 and reorders it like any clip', () => {
    const moved = applyTimelineMove(
      [placeholder, mainClip],
      [
        { id: 'note', track: 'video', startUs: 3e6, inUs: 0, outUs: 2e6 },
        { id: 'main', track: 'video', startUs: 0, inUs: 0, outUs: 3e6 },
      ],
      sources,
    );
    expect(moved?.map((item) => [item.id, item.startUs])).toEqual([
      ['main', 0],
      ['note', 3e6],
    ]);
    expect(moved?.[1].note).toEqual(placeholder.note);
  });

  test('a placeholder cannot leave V1 or change its length by dragging', () => {
    expect(
      applyTimelineMove(
        [placeholder],
        [{ id: 'note', track: 'video2', startUs: 0, inUs: 0, outUs: 2e6 }],
        sources,
      ),
    ).toBeUndefined();
    const kept = applyTimelineMove(
      [placeholder],
      [{ id: 'note', track: 'video', startUs: 0, inUs: 5e5, outUs: 9e6 }],
      sources,
    );
    expect(kept?.[0]).toMatchObject({ inUs: 0, outUs: 2e6 });
  });

  test('moving a normal clip to V2 still works while a placeholder is on V1', () => {
    const moved = moveClipToTrack(
      { clips: [placeholder, mainClip], videoTrackCount: 2 },
      'main',
      'video2',
      sources,
    );
    expect(moved?.find((item) => item.id === 'main')?.track).toBe('video2');
  });
});
