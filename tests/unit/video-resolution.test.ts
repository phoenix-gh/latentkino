import { expect, test } from 'vitest';
import type { ModelConfig, VideoResolution } from '../../src/shared/domain';
import { resolveApiVideoSize } from '../../src/shared/video-generation';

const model: ModelConfig = {
  id: 'video',
  name: '视频模型',
  model: 'video-model',
  timeoutMs: 30000,
  videoOptions: {
    sizes: ['1920x1080', '1280x720', '720x1280', '854x480', '480x854', '720x720'],
  },
};

test.each([
  { resolution: '480p', width: 1920, height: 1080, expected: '854x480' },
  { resolution: '720p', width: 1920, height: 1080, expected: '1280x720' },
  { resolution: '480p', width: 1080, height: 1920, expected: '480x854' },
  { resolution: '720p', width: 1080, height: 1920, expected: '720x1280' },
  { resolution: '720p', width: 1000, height: 1000, expected: '720x720' },
])(
  'API video size follows the selected tier and orientation ($resolution, $width x $height)',
  ({ resolution, width, height, expected }) => {
    expect(
      resolveApiVideoSize(model, { width, height, resolution: resolution as VideoResolution }),
    ).toBe(expected);
  },
);

test('an unsupported API resolution is rejected instead of silently generating another tier', () => {
  const onlyHd: ModelConfig = { ...model, videoOptions: { sizes: ['1280x720', '720x1280'] } };
  expect(() =>
    resolveApiVideoSize(onlyHd, { width: 1920, height: 1080, resolution: '480p' }),
  ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_RESOLUTION' }));
});

test('legacy API videos without a tier keep their existing size selection', () => {
  expect(resolveApiVideoSize(model, { width: 1920, height: 1080 })).toBe('1920x1080');
});
