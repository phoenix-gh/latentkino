import { expect, test } from 'vitest';
import {
  DEFAULT_ASPECT_RATIO_VALUES,
  withDefaultAspectRatioValues,
} from '../../src/features/workflows/aspect-ratio-defaults';
import type { Mapping } from '../../src/shared/domain';

test('empty mappings receive the exact eight values from the selected workflow', () => {
  expect(withDefaultAspectRatioValues([])).toEqual([
    { ratio: '1:1', value: '1:1 (Square)' },
    { ratio: '2:3', value: '2:3 (Portrait Photo)' },
    { ratio: '3:2', value: '3:2 (Photo)' },
    { ratio: '3:4', value: '3:4 (Portrait Standard)' },
    { ratio: '4:3', value: '4:3 (Standard)' },
    { ratio: '9:16', value: '9:16 (Portrait Widescreen)' },
    { ratio: '16:9', value: '16:9 (Widescreen)' },
    { ratio: '21:9', value: '21:9 (Ultrawide)' },
  ]);
});

test('completion keeps custom values, numeric values and extra ratios in their original order', () => {
  const existing: NonNullable<Mapping['aspectRatioValues']> = [
    { ratio: '16:9', value: 'landscape' },
    { ratio: '9:16', value: 3 },
    { ratio: '5:4', value: 'custom' },
  ];
  const completed = withDefaultAspectRatioValues(existing);

  expect(completed.slice(0, existing.length)).toEqual(existing);
  expect(completed.slice(existing.length).map((row) => row.ratio)).toEqual([
    '1:1',
    '2:3',
    '3:2',
    '3:4',
    '4:3',
    '21:9',
  ]);
  expect(new Set(completed.map((row) => row.ratio)).size).toBe(completed.length);
  expect(withDefaultAspectRatioValues(completed)).toEqual(completed);
});

test('editing a completed table cannot change existing rows, shared defaults or another table', () => {
  const existing: NonNullable<Mapping['aspectRatioValues']> = [{ ratio: '16:9', value: 'wide' }];
  const completed = withDefaultAspectRatioValues(existing);
  const anotherTable = withDefaultAspectRatioValues(existing);
  const defaultSnapshot = structuredClone(DEFAULT_ASPECT_RATIO_VALUES);

  completed[0].value = 'changed';
  completed[1].ratio = '5:4';
  completed[1].value = 'custom';

  expect(existing).toEqual([{ ratio: '16:9', value: 'wide' }]);
  expect(DEFAULT_ASPECT_RATIO_VALUES).toEqual(defaultSnapshot);
  expect(anotherTable[0]).toEqual({ ratio: '16:9', value: 'wide' });
  expect(anotherTable[1]).toEqual({ ratio: '1:1', value: '1:1 (Square)' });
  expect(completed).not.toBe(existing);
  expect(anotherTable[0]).not.toBe(existing[0]);
  expect(anotherTable[1]).not.toBe(DEFAULT_ASPECT_RATIO_VALUES[0]);
});
