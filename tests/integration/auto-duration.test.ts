/**
 * 视频时长可以设为“自动”：不固定目标时长，由剧本按剧情需要决定。
 * 提示词用 {{target_duration}} 说明目标时长；旧的 {{target_seconds}} 在自动时为空。
 */
import { expect, test } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { authoringValues } from '../../src/features/prompts/context';
import { DEFAULT_SPEC } from '../../src/shared/domain';

test('视频规格接受自动时长，仍拒绝无效秒数', async () =>
  withContinuousFixture(async (fixture) => {
    const saved = fixture.projects.saveVideo({
      ...fixture.video,
      spec: { ...fixture.video.spec, targetSeconds: 'auto' },
    });
    expect(saved.spec.targetSeconds).toBe('auto');
    expect(() =>
      fixture.projects.saveVideo({ ...saved, spec: { ...saved.spec, targetSeconds: 0 } }),
    ).toThrow();
  }));

test('目标时长变量：固定秒数写成“40 秒”，自动写成按剧情决定', () => {
  const base = { creative: '', style: '', assets: [] };
  const fixed = authoringValues({ ...base, spec: { ...DEFAULT_SPEC, targetSeconds: 40 } });
  expect(fixed.target_seconds).toBe(40);
  expect(fixed.target_duration).toBe('40 秒');
  const auto = authoringValues({ ...base, spec: { ...DEFAULT_SPEC, targetSeconds: 'auto' } });
  expect(auto.target_seconds).toBe('');
  expect(auto.target_duration).toBe('不限，按剧情需要决定');
});
