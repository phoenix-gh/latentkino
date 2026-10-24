import { test, expect, vi } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { SettingsService, MASK } from '../../src/features/settings/service';
test('model discovery uses draft settings and stored secrets without saving, and deduplicates IDs', async () => {
  const db = openDatabase(':memory:'),
    values = new Map<string, string>(),
    settings = new SettingsService(db, '', {
      get: (k) => values.get(k) ?? '',
      set: (k, v) => {
        values.set(k, v);
      },
    });
  const fetcher = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'b' }, { id: '' }] })),
    );
  try {
    const p = settings.saveProvider({
      name: 'P',
      baseUrl: 'https://example.test/v1',
      apiKey: 'key',
      headers: [{ name: 'X-Token', value: 'secret', enabled: true, sensitive: true }],
      enabled: true,
      models: [],
    });
    expect(p.headers[0].value).toBe(MASK);
    expect(
      await settings.fetchModels({ ...p, baseUrl: 'https://example.test/other', apiKey: '' }),
    ).toEqual(['a', 'b']);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://example.test/other/models');
    const headers = new Headers(options?.headers);
    expect(headers.get('Authorization')).toBe('Bearer key');
    expect(headers.get('X-Token')).toBe('secret');
    expect(settings.list().providers[0].baseUrl).toBe(p.baseUrl);
    fetcher.mockResolvedValueOnce(new Response('secret', { status: 401 }));
    await expect(settings.fetchModels({ ...p, apiKey: '' })).rejects.toThrow('HTTP 401');
    fetcher.mockResolvedValueOnce(new Response('{}'));
    await expect(settings.fetchModels({ ...p, apiKey: '' })).rejects.toThrow('模型列表');
  } finally {
    fetcher.mockRestore();
    db.close();
  }
});
