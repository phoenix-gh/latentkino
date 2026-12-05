/**
 * 官网账号登录、方案同步与安全令牌持久化服务。
 * 会话令牌与官方 API 密钥经 EncryptedSecretStore 加密保存，仅将非敏感资料缓存在 StudioDb 中。
 */
import { z } from 'zod';
import { resolveHubBaseUrl } from '../comfy/web-hub';
import type { SecretStore } from '../settings/service';
import { assert, StudioError } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';

const ACCOUNT_PROFILE_KEY = 'studio-account-profile';
const ACCOUNT_TOKEN_SECRET_ID = 'studio-account-session-token';
const ACCOUNT_API_KEY_SECRET_ID = 'studio-account-official-api-key';

const planEntitlementSchema = z.object({
  key: z.string(),
  label: z.string(),
  value: z.string().optional().default(''),
  included: z.boolean().optional().default(true),
});

const accountPlanSchema = z.object({
  id: z.string().optional().default(''),
  slug: z.string(),
  name: z.string(),
  badge: z.string().optional().default(''),
  tagline: z.string().optional().default(''),
  includedApiCredits: z.number().optional().default(0),
  workflowAccessLevel: z.string().optional().default('free'),
  entitlements: z.array(planEntitlementSchema).optional().default([]),
});

const accountUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  nickname: z.string().optional().default(''),
  avatarUrl: z.string().optional().default(''),
  emailVerified: z.boolean().optional().default(true),
  authProviders: z.array(z.string()).optional().default([]),
  googleLinked: z.boolean().optional().default(false),
  hasPassword: z.boolean().optional().default(false),
  planSlug: z.string().optional().default('free-oss'),
  status: z.string().optional().default('active'),
  apiCreditsBalance: z.number().optional().default(0),
  apiKeyMasked: z.string().optional().default(''),
  expiresAt: z.string().optional().default(''),
  createdAt: z.string().optional().default(''),
  lastLoginAt: z.string().optional().default(''),
});

const officialApiSchema = z.object({
  gatewayUrl: z.string().optional().default(''),
  apiKey: z.string().optional().default(''),
});

const desktopExchangeResponseSchema = z.object({
  ok: z.boolean().optional(),
  token: z.string().min(8),
  user: accountUserSchema,
  currentPlan: accountPlanSchema.nullable().optional(),
  officialApi: officialApiSchema.optional(),
});

const authMeResponseSchema = z.object({
  authenticated: z.boolean(),
  user: accountUserSchema.nullable(),
  currentPlan: accountPlanSchema.nullable().optional(),
  officialApi: officialApiSchema.optional(),
});

export type StudioAccountPlan = z.infer<typeof accountPlanSchema>;
export type StudioAccountUser = z.infer<typeof accountUserSchema>;

interface StoredAccountProfile {
  webHubUrl: string;
  user: StudioAccountUser;
  currentPlan: StudioAccountPlan | null;
  gatewayUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  syncedAt: string;
}

export interface StudioAccountStatus {
  authenticated: boolean;
  webHubUrl: string;
  user: StudioAccountUser | null;
  currentPlan: StudioAccountPlan | null;
  officialApi: {
    gatewayUrl: string;
    apiKeyMasked: string;
    hasApiKey: boolean;
  };
  syncedAt: string;
}

export interface AccountAuthorizeInput {
  code?: string;
  token?: string;
  sourceUrl?: string;
}

export type AccountWebPage = 'auth' | 'account' | 'billing' | 'pricing';

function maskKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 10) return 'sk-****';
  return `${trimmed.slice(0, 6)}****${trimmed.slice(-4)}`;
}

export class StudioAccountService {
  constructor(
    private db: StudioDb,
    private secrets: SecretStore,
    private notify: (event: unknown) => void,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private readStoredProfile(): StoredAccountProfile | null {
    const row = this.db.get<StoredAccountProfile>('preference', ACCOUNT_PROFILE_KEY);
    return row?.data ?? null;
  }

  private writeStoredProfile(profile: StoredAccountProfile) {
    this.db.put('preference', ACCOUNT_PROFILE_KEY, profile);
  }

  private clearStoredCredentials() {
    this.db.remove('preference', ACCOUNT_PROFILE_KEY);
    this.secrets.set(ACCOUNT_TOKEN_SECRET_ID, '');
    this.secrets.set(ACCOUNT_API_KEY_SECRET_ID, '');
  }

  status(): StudioAccountStatus {
    const stored = this.readStoredProfile();
    const token = this.secrets.get(ACCOUNT_TOKEN_SECRET_ID);
    const defaultHubUrl = resolveHubBaseUrl();
    if (!stored || !token) {
      return {
        authenticated: false,
        webHubUrl: stored?.webHubUrl || defaultHubUrl,
        user: null,
        currentPlan: null,
        officialApi: {
          gatewayUrl: '',
          apiKeyMasked: '',
          hasApiKey: false,
        },
        syncedAt: '',
      };
    }

    return {
      authenticated: true,
      webHubUrl: stored.webHubUrl || defaultHubUrl,
      user: stored.user,
      currentPlan: stored.currentPlan,
      officialApi: {
        gatewayUrl: stored.gatewayUrl,
        apiKeyMasked: stored.apiKeyMasked,
        hasApiKey: stored.hasApiKey,
      },
      syncedAt: stored.syncedAt,
    };
  }

  buildWebUrl(page: AccountWebPage, locale: 'zh' | 'en' = 'zh'): { url: string } {
    const stored = this.readStoredProfile();
    const baseUrl = resolveHubBaseUrl(stored?.webHubUrl);
    const prefix = locale === 'en' ? '/en' : '';
    if (page === 'auth') {
      return { url: `${baseUrl}${prefix}/auth?client=desktop` };
    }
    if (page === 'billing') {
      return { url: `${baseUrl}${prefix}/account?tab=billing` };
    }
    if (page === 'pricing') {
      return { url: `${baseUrl}${prefix}/pricing` };
    }
    return { url: `${baseUrl}${prefix}/account` };
  }

  async authorize(input: AccountAuthorizeInput): Promise<StudioAccountStatus> {
    const code = input.code?.trim() ?? '';
    const directToken = input.token?.trim() ?? '';
    assert(code || directToken, 'ACCOUNT_AUTH_EMPTY', '缺少官网授权码或令牌。');

    const baseUrl = resolveHubBaseUrl(input.sourceUrl);
    let sessionToken = directToken;
    let user: StudioAccountUser;
    let currentPlan: StudioAccountPlan | null = null;
    let gatewayUrl = '';
    let apiKey = '';

    if (code) {
      const exchanged = await this.exchangeDesktopCode(baseUrl, code);
      sessionToken = exchanged.token;
      user = exchanged.user;
      currentPlan = exchanged.currentPlan ?? null;
      gatewayUrl = exchanged.officialApi?.gatewayUrl ?? '';
      apiKey = exchanged.officialApi?.apiKey ?? '';
    } else {
      const fetched = await this.fetchAccountMe(baseUrl, directToken);
      user = fetched.user;
      currentPlan = fetched.currentPlan ?? null;
      gatewayUrl = fetched.officialApi?.gatewayUrl ?? '';
      apiKey = fetched.officialApi?.apiKey ?? '';
    }

    this.saveAuthorizedAccount({
      webHubUrl: baseUrl,
      sessionToken,
      user,
      currentPlan,
      gatewayUrl,
      apiKey,
    });

    this.notify({ type: 'account.changed' });
    return this.status();
  }

  async refresh(): Promise<StudioAccountStatus> {
    const stored = this.readStoredProfile();
    const token = this.secrets.get(ACCOUNT_TOKEN_SECRET_ID);
    assert(stored && token, 'ACCOUNT_NOT_SIGNED_IN', '尚未登录官网账号。');

    const baseUrl = resolveHubBaseUrl(stored.webHubUrl);
    try {
      const fetched = await this.fetchAccountMe(baseUrl, token);
      this.saveAuthorizedAccount({
        webHubUrl: baseUrl,
        sessionToken: token,
        user: fetched.user,
        currentPlan: fetched.currentPlan ?? null,
        gatewayUrl: fetched.officialApi?.gatewayUrl ?? '',
        apiKey: fetched.officialApi?.apiKey ?? '',
      });
      this.notify({ type: 'account.changed' });
      return this.status();
    } catch (error) {
      if (error instanceof StudioError && error.code === 'ACCOUNT_SESSION_EXPIRED') {
        this.clearStoredCredentials();
        this.notify({ type: 'account.changed' });
      }
      throw error;
    }
  }

  async logout(): Promise<StudioAccountStatus> {
    const stored = this.readStoredProfile();
    const token = this.secrets.get(ACCOUNT_TOKEN_SECRET_ID);

    if (stored && token) {
      const baseUrl = resolveHubBaseUrl(stored.webHubUrl);
      await this.fetchFn(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      }).catch(() => {});
    }

    this.clearStoredCredentials();
    this.notify({ type: 'account.changed' });
    return this.status();
  }

  private saveAuthorizedAccount(params: {
    webHubUrl: string;
    sessionToken: string;
    user: StudioAccountUser;
    currentPlan: StudioAccountPlan | null;
    gatewayUrl: string;
    apiKey: string;
  }) {
    this.secrets.set(ACCOUNT_TOKEN_SECRET_ID, params.sessionToken);
    this.secrets.set(ACCOUNT_API_KEY_SECRET_ID, params.apiKey);

    const masked = params.apiKey ? maskKey(params.apiKey) : params.user.apiKeyMasked || '';
    this.writeStoredProfile({
      webHubUrl: params.webHubUrl,
      user: params.user,
      currentPlan: params.currentPlan,
      gatewayUrl: params.gatewayUrl,
      apiKeyMasked: masked,
      hasApiKey: Boolean(params.apiKey),
      syncedAt: new Date().toISOString(),
    });
  }

  private async exchangeDesktopCode(baseUrl: string, code: string) {
    let response: Response;
    try {
      response = await this.fetchFn(`${baseUrl}/api/auth/desktop-exchange`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new StudioError('ACCOUNT_NETWORK_ERROR', '无法连接官网完成授权，请检查网络连接。');
    }

    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      throw new StudioError(
        'ACCOUNT_EXCHANGE_FAILED',
        payload.error || `官网授权交换失败（HTTP ${response.status}）。`,
      );
    }

    const parsed = desktopExchangeResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new StudioError('ACCOUNT_INVALID_RESPONSE', '官网返回的账号数据格式无效。');
    }
    return parsed.data;
  }

  private async fetchAccountMe(baseUrl: string, token: string) {
    let response: Response;
    try {
      response = await this.fetchFn(`${baseUrl}/api/auth/me`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new StudioError('ACCOUNT_NETWORK_ERROR', '无法连接官网刷新账号状态，请检查网络。');
    }

    if (response.status === 401) {
      throw new StudioError('ACCOUNT_SESSION_EXPIRED', '官网登录状态已过期，请重新登录。');
    }

    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) {
      throw new StudioError(
        'ACCOUNT_FETCH_FAILED',
        payload.error || `读取官网账号信息失败（HTTP ${response.status}）。`,
      );
    }

    const parsed = authMeResponseSchema.safeParse(payload);
    if (!parsed.success || !parsed.data.authenticated || !parsed.data.user) {
      throw new StudioError('ACCOUNT_SESSION_EXPIRED', '官网登录状态无效，请重新登录。');
    }
    return {
      user: parsed.data.user,
      currentPlan: parsed.data.currentPlan ?? null,
      officialApi: parsed.data.officialApi,
    };
  }
}
