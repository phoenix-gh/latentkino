import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  readTimelineZoom,
  scrollLeftForZoomAnchor,
  writeTimelineZoom,
  zoomByWheel,
} from '../../src/features/editing/timeline-zoom';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('timeline zoom preference', () => {
  test('is remembered per video and falls back to the default', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    expect(readTimelineZoom('v1')).toBe(DEFAULT_ZOOM);
    writeTimelineZoom('v1', 150);
    writeTimelineZoom('v2', 30);
    expect(readTimelineZoom('v1')).toBe(150);
    expect(readTimelineZoom('v2')).toBe(30);
    expect(readTimelineZoom('v3')).toBe(DEFAULT_ZOOM);
  });

  test('ignores invalid values and unavailable storage', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    storage.setItem('editing.timelineZoom.v1', 'abc');
    expect(readTimelineZoom('v1')).toBe(DEFAULT_ZOOM);
    storage.setItem('editing.timelineZoom.v1', '9999');
    expect(readTimelineZoom('v1')).toBe(MAX_ZOOM);
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(readTimelineZoom('v1')).toBe(DEFAULT_ZOOM);
    expect(() => writeTimelineZoom('v1', 100)).not.toThrow();
  });

  test('zooms in on wheel up and out on wheel down within bounds', () => {
    expect(zoomByWheel(DEFAULT_ZOOM, -100)).toBe(90);
    expect(zoomByWheel(DEFAULT_ZOOM, 100)).toBe(70);
    expect(zoomByWheel(DEFAULT_ZOOM, 0)).toBe(DEFAULT_ZOOM);
    expect(zoomByWheel(MIN_ZOOM, -100)).toBe(15);
    expect(zoomByWheel(MIN_ZOOM, 100)).toBe(MIN_ZOOM);
    expect(zoomByWheel(MAX_ZOOM, -100)).toBe(MAX_ZOOM);
  });

  test('keeps the hovered timestamp aligned under the pointer when zooming', () => {
    const startLeft = 20;
    const pointerX = startLeft + 8 * 80;
    const nextScrollLeft = scrollLeftForZoomAnchor({
      currentZoom: 80,
      nextZoom: 90,
      scrollLeft: 0,
      pointerX,
      startLeft,
    });
    expect(nextScrollLeft).toBe(80);
    expect(
      scrollLeftForZoomAnchor({
        currentZoom: 80,
        nextZoom: 90,
        scrollLeft: 0,
        pointerX: 10,
        startLeft,
      }),
    ).toBe(0);
  });
});
