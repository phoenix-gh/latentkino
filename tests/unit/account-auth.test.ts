import { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { StudioAccountService } from '../../src/features/account/service';
import { extractDeepLinkFromArgv, parseDeepLinkUrl } from '../../src/shared/deep-link';
import { openDatabase } from '../../src/storage/database';
import { EncryptedSecretStore } from '../../src/storage/secret-store';

function createMemorySecrets() {
  const db = openDatabase(':memory:');
  const secrets = new EncryptedSecretStore(db, randomBytes(32));
  return { db, secrets };
}

test('parseDeepLinkUrl 解析 mkstudio://auth 授权回调并过滤非法参数', () => {
  expect(
    parseDeepLinkUrl(
      'mkstudio://auth?code=lkd_1234567890abcdef&source=https%3A%2F%2Flatentkino.com%2F',
    ),
  ).toEqual({
    kind: 'auth',
    code: 'lkd_1234567890abcdef',
    sourceUrl: 'https://latentkino.com',
  });

  expect(
    parseDeepLinkUrl(
      'mkstudio://auth?token=mk_sess_abcdef123456&email=creator%40example.com&source=http%3A%2F%2Flocalhost%3A4321',
    ),
  ).toEqual({
    kind: 'auth',
    token: 'mk_sess_abcdef123456',
    email: 'creator@example.com',
    sourceUrl: 'http://localhost:4321',
  });

  // 忽略不安全的非本机 HTTP 源站，但仍保留合法授权码。
  expect(
    parseDeepLinkUrl('mkstudio://auth?code=lkd_1234567890abcdef&source=http%3A%2F%2Fevil.test'),
  ).toEqual({
    kind: 'auth',
    code: 'lkd_1234567890abcdef',
  });

  expect(parseDeepLinkUrl('mkstudio://auth?code=short')).toBeNull();
  expect(parseDeepLinkUrl('mkstudio://auth')).toBeNull();
  expect(
    extractDeepLinkFromArgv(['electron.exe', 'mkstudio://auth?code=lkd_valid_code_123456']),
  ).toEqual({
    kind: 'auth',
    code: 'lkd_valid_code_123456',
  });
});

test('StudioAccountService 完成一次性码授权、刷新、过期清理与登出', async () => {
  const { db, secrets } = createMemorySecrets();
  const events: unknown[] = [];
  let meStatus = 200;
  let logoutCalled = false;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === 'https://latentkino.com/api/auth/desktop-exchange') {
      const body = JSON.parse(String(init?.body || '{}')) as { code?: string };
      expect(body.code).toBe('lkd_demo_code_123456');
      return new Response(
        JSON.stringify({
          ok: true,
          token: 'mk_sess_desktop_token_999',
          user: {
            id: 'mem-001',
            email: 'director@latentkino.com',
            nickname: '导演小映',
            emailVerified: true,
            authProviders: ['google', 'email'],
            googleLinked: true,
            hasPassword: true,
            planSlug: 'pro-creator',
            status: 'active',
            apiCreditsBalance: 1200,
            expiresAt: '2027-06-01',
          },
          currentPlan: {
            id: 'plan-pro-creator',
            slug: 'pro-creator',
            name: 'Pro 创作者会员',
            badge: 'PRO',
            includedApiCredits: 1200,
            workflowAccessLevel: 'pro',
            entitlements: [
              {
                key: 'desktop',
                label: '开源桌面端全部本地功能',
                value: '永久免费',
                included: true,
              },
            ],
          },
          officialApi: {
            gatewayUrl: 'https://api.latentkino.com',
            apiKey: 'sk-live-secret-9876543210',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url === 'https://latentkino.com/api/auth/me') {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer mk_sess_desktop_token_999');
      if (meStatus === 401) {
        return new Response(JSON.stringify({ authenticated: false, user: null }), { status: 401 });
      }
      return new Response(
        JSON.stringify({
          authenticated: true,
          user: {
            id: 'mem-001',
            email: 'director@latentkino.com',
            nickname: '导演小映',
            emailVerified: true,
            authProviders: ['google', 'email'],
            googleLinked: true,
            hasPassword: true,
            planSlug: 'pro-creator',
            status: 'active',
            apiCreditsBalance: 980,
            expiresAt: '2027-06-01',
          },
          currentPlan: {
            id: 'plan-pro-creator',
            slug: 'pro-creator',
            name: 'Pro 创作者会员',
            badge: 'PRO',
            includedApiCredits: 1200,
            workflowAccessLevel: 'pro',
            entitlements: [],
          },
          officialApi: {
            gatewayUrl: 'https://api.latentkino.com',
            apiKey: 'sk-live-secret-9876543210',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url === 'https://latentkino.com/api/auth/logout') {
      logoutCalled = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    return new Response('Not Found', { status: 404 });
  };

  const service = new StudioAccountService(db, secrets, (event) => events.push(event), mockFetch);

  expect(service.status().authenticated).toBe(false);

  const authorized = await service.authorize({
    code: 'lkd_demo_code_123456',
    sourceUrl: 'https://latentkino.com',
  });
  expect(authorized.authenticated).toBe(true);
  expect(authorized.user?.email).toBe('director@latentkino.com');
  expect(authorized.currentPlan?.name).toBe('Pro 创作者会员');
  expect(authorized.officialApi.hasApiKey).toBe(true);
  expect(authorized.officialApi.apiKeyMasked).toBe('sk-liv****3210');
  expect(service.buildWebUrl('billing', 'zh').url).toBe(
    'https://latentkino.com/account?tab=billing',
  );
  expect(service.buildWebUrl('auth', 'en').url).toBe(
    'https://latentkino.com/en/auth?client=desktop',
  );

  const refreshed = await service.refresh();
  expect(refreshed.user?.apiCreditsBalance).toBe(980);

  await service.logout();
  expect(logoutCalled).toBe(true);
  expect(service.status().authenticated).toBe(false);

  // 重新授权后模拟远端会话失效（401），应自动清空本机过期凭据。
  await service.authorize({
    code: 'lkd_demo_code_123456',
    sourceUrl: 'https://latentkino.com',
  });
  meStatus = 401;
  await expect(service.refresh()).rejects.toThrow('官网登录状态已过期');
  expect(service.status().authenticated).toBe(false);
  expect(events.length).toBeGreaterThanOrEqual(4);
  db.close();
});
