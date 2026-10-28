import { expect, test } from 'vitest';
import { videoSpecWithAspectRatio } from '../../src/shared/video-aspect-ratio';

test('changing video ratio preserves the long edge and other video settings', () => {
  const spec = { aspectRatio: '16:9', width: 1920, height: 1080, fps: 24, targetSeconds: 60 };
  expect(videoSpecWithAspectRatio(spec, '9:16')).toEqual({
    aspectRatio: '9:16',
    width: 1080,
    height: 1920,
    fps: 24,
    targetSeconds: 60,
  });
  expect(videoSpecWithAspectRatio(spec, '1:1')).toMatchObject({ width: 1920, height: 1920 });
});
