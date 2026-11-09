import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  readTimelineZoom,
  writeTimelineZoom,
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
});
