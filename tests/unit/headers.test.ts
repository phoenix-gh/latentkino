import { test, expect } from 'vitest';
import { buildHeaders } from '../../src/features/settings/headers';
test('case-insensitive custom headers override defaults and disabled values stay absent', () => {
  const h = buildHeaders({ Authorization: 'Bearer old' }, [
    { name: 'authorization', value: 'Bearer new', enabled: true },
    { name: 'X-Hidden', value: 'secret', enabled: false },
  ]);
  expect(h.get('Authorization')).toBe('Bearer new');
  expect(h.has('X-Hidden')).toBe(false);
});
test('header injection and invalid header names cannot be persisted', () => {
  expect(() =>
    buildHeaders({}, [{ name: 'X-Test', value: 'a\r\nInjected: yes', enabled: true }]),
  ).toThrow(expect.objectContaining({ code: 'INVALID_HEADER' }));
  expect(() => buildHeaders({}, [{ name: 'invalid name', value: 'x', enabled: true }])).toThrow(
    expect.objectContaining({ code: 'INVALID_HEADER' }),
  );
});
