import { test, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../../src/storage/database';
import { SettingsService } from '../../src/features/settings/service';
test('a sole enabled model is usable without a default, while multiple models require a choice', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-model-choice-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
    const a = settings.saveProvider({
      name: 'A',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm1', name: 'M1', model: 'model-one', timeoutMs: 1000 }],
    });
    expect(settings.resolveModel().model.id).toBe('m1');
    settings.saveProvider({
      name: 'Disabled',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: false,
      models: [{ id: 'disabled', name: 'disabled', model: 'disabled', timeoutMs: 1000 }],
    });
    expect(settings.resolveModel().model.id).toBe('m1');
    const b = settings.saveProvider({
      name: 'B',
      baseUrl: 'http://localhost/v1',
      headers: [],
      enabled: true,
      models: [{ id: 'm2', name: 'M2', model: 'model-two', timeoutMs: 1000 }],
    });
    expect(() => settings.resolveModel()).toThrow(
      expect.objectContaining({ code: 'MODEL_SELECTION_REQUIRED' }),
    );
    settings.setDefaultModel({ providerId: a.id, modelId: 'm1' });
    expect(settings.resolveModel().model.id).toBe('m1');
    expect(settings.resolveModel({ providerId: b.id, modelId: 'm2' }).model.id).toBe('m2');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('multiple providers persist without exposing secrets in readable configuration', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-settings-')),
    db = openDatabase(join(root, 'db.sqlite'));
  const secrets = new Map<string, string>();
  const secretStore = {
    set: (k: string, v: string) => {
      secrets.set(k, v);
    },
    get: (k: string) => secrets.get(k) ?? '',
  };
  try {
    const s = new SettingsService(db, root, secretStore);
    let p = s.saveProvider({
      name: '提供商 A',
      baseUrl: 'https://example.test/v1',
      apiKey: 'test-secret-value',
      headers: [],
      models: [{ id: 'm1', name: '模型', model: 'model', timeoutMs: 1000 }],
      enabled: true,
    });
    s.saveProvider({
      name: '提供商 B',
      baseUrl: 'https://b.test/v1',
      apiKey: 'b-secret',
      headers: [],
      models: [],
      enabled: true,
    });
    expect(s.list().providers).toHaveLength(2);
    expect(JSON.stringify(s.list())).not.toContain('test-secret-value');
    p = s.saveProvider({ ...p, name: '新名字' });
    expect(s.resolveProvider(p.id).apiKey).toBe('test-secret-value');
    s.setDefaultModel({ providerId: p.id, modelId: 'm1' });
    expect(s.list().defaultModelRef?.providerId).toBe(p.id);
    p = s.saveProvider({
      ...p,
      headers: [
        { name: 'Authorization', value: 'Bearer private-token', enabled: true, sensitive: true },
      ],
    });
    p = s.saveProvider({ ...p, name: '可再次修改' });
    expect(s.resolveProvider(p.id).headers[0].value).toBe('Bearer private-token');
    expect(() =>
      s.saveProvider({ ...p, headers: p.headers.map((h) => ({ ...h, sensitive: false })) }),
    ).toThrow(expect.objectContaining({ code: 'SECRET_REQUIRED' }));
    expect(() =>
      s.saveProvider({ ...p, revision: p.revision - 1, apiKey: 'stale-overwrite' }),
    ).toThrow(expect.objectContaining({ code: 'REVISION_CONFLICT' }));
    expect(s.resolveProvider(p.id).apiKey).toBe('test-secret-value');
    p = s.saveProvider({ ...p, clearKey: true });
    expect((p as any).clearKey).toBeUndefined();
    expect(s.resolveProvider(p.id).apiKey).toBe('');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('provider API type defaults for legacy data, persists and validates', () => {
  const root = mkdtempSync(join(tmpdir(), 'mk-api-types-')),
    db = openDatabase(join(root, 'db.sqlite'));
  try {
    const settings = new SettingsService(db, root, { get: () => '', set: () => {} });
    let provider = settings.saveProvider({
      name: 'Legacy',
      baseUrl: 'http://localhost/v1',
      headers: [],
      models: [],
      enabled: true,
    });
    expect(provider.apiType).toBe('chat-completions');
    provider = settings.saveProvider({ ...provider, apiType: 'responses' });
    expect(settings.resolveProvider(provider.id).apiType).toBe('responses');
    expect(settings.list().providers[0].apiType).toBe('responses');
    expect(() => settings.saveProvider({ ...provider, apiType: 'unknown' as any })).toThrow(
      expect.objectContaining({ code: 'INVALID_API_TYPE' }),
    );
    expect(settings.resolveProvider(provider.id).apiType).toBe('responses');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
