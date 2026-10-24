import { test, expect } from 'vitest';
import {
  assertModeInputs,
  MODE_REQUIREMENTS,
  modeReferences,
} from '../../src/shared/generation-modes';
const refs = (roles: string[], ids?: string[]) =>
  roles.map((role, slot) => ({ assetVersionId: ids?.[slot] ?? String(slot), role, slot }));
test('mode policies validate required endpoints and distinct images', () => {
  expect(() => assertModeInputs('T2VA', [])).not.toThrow();
  for (const mode of ['I2VA', 'L2VA', 'FL2VA', 'Reference'] as const)
    expect(() => assertModeInputs(mode, [])).toThrow(
      expect.objectContaining({ code: 'MISSING_INPUT' }),
    );
  expect(() => assertModeInputs('I2VA', refs(['last_frame']))).toThrow();
  expect(() => assertModeInputs('L2VA', refs(['first_frame']))).toThrow();
  expect(() =>
    assertModeInputs('FL2VA', refs(['first_frame', 'last_frame'], ['same', 'same'])),
  ).toThrow();
  expect(() => assertModeInputs('FL2VA', refs(['scene', 'last_frame']))).not.toThrow();
  expect(() => assertModeInputs('Reference', refs(['character']))).not.toThrow();
  expect(new Set(Object.values(MODE_REQUIREMENTS)).size).toBe(5);
});

test('H3 keyframe inputs are ordered and numbered in the same order as submitted images', () => {
  const input = refs(['last_frame', 'scene', 'first_frame']);
  expect(modeReferences('FL2VA', input).map((r) => [r.assetVersionId, r.slot])).toEqual([
    ['2', 0],
    ['0', 1],
  ]);
  expect(modeReferences('I2VA', input).map((r) => r.assetVersionId)).toEqual(['2']);
  expect(modeReferences('L2VA', input).map((r) => r.assetVersionId)).toEqual(['0']);
  expect(modeReferences('T2VA', input)).toEqual([]);
  expect(modeReferences('Reference', input)).toEqual(input);
});
