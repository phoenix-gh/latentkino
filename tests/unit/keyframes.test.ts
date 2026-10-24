import { test, expect } from 'vitest';
import { resolveKeyframes } from '../../src/features/jobs/keyframes';
test('fallback keyframes exclude explicitly assigned opposite endpoints', () => {
  const refs = (roles: string[]) =>
    roles.map((role, slot) => ({ assetVersionId: String(slot), role, slot }));
  expect(resolveKeyframes(refs(['last_frame', 'scene']))).toEqual({ first: 1, last: 0 });
  expect(resolveKeyframes(refs(['scene', 'first_frame']))).toEqual({ first: 1, last: 0 });
  expect(resolveKeyframes(refs(['character', 'scene']))).toEqual({ first: 0, last: 1 });
  expect(resolveKeyframes(refs(['last_frame', 'first_frame']))).toEqual({ first: 1, last: 0 });
  expect(resolveKeyframes(refs(['last_frame']))).toEqual({ first: 0, last: 0 });
});
