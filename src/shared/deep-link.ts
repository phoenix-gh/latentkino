/** 解析并校验来自官网的 mkstudio:// 深链协议（一键导入工作流与官网账号授权回调）。 */

export interface DeepLinkWorkflowImport {
  kind: 'import-workflow';
  slug: string;
  sourceUrl?: string;
}

export interface DeepLinkAccountAuth {
  kind: 'auth';
  code?: string;
  token?: string;
  email?: string;
  sourceUrl?: string;
}

export type StudioDeepLink = DeepLinkWorkflowImport | DeepLinkAccountAuth;

const VALID_SLUG = /^[a-z0-9][a-z0-9._-]{0,120}$/i;
const VALID_AUTH_CREDENTIAL = /^[A-Za-z0-9._-]{8,256}$/;

/** 仅允许安全源站：公网 HTTPS 或本机回环 HTTP（用于本地开发联调），且禁止携带凭据。 */
export function normalizeWebHubUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.username || parsed.password) return null;
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (parsed.protocol !== 'https:' && !isLocalHttp) return null;
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

const SUPPORTED_PROTOCOLS = new Set(['mkstudio:', 'latentkino:']);

/** 解析 mkstudio:// 或 latentkino:// 深链协议（import-workflow 与 auth）。 */
export function parseDeepLinkUrl(rawUrl: string): StudioDeepLink | null {
  const trimmed = rawUrl.trim();
  const lowered = trimmed.toLowerCase();
  if (!lowered.startsWith('mkstudio://') && !lowered.startsWith('latentkino://')) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed || !SUPPORTED_PROTOCOLS.has(parsed.protocol)) return null;

  const action = (parsed.hostname || parsed.pathname.replace(/^\/+/, '')).toLowerCase();
  const rawSource = parsed.searchParams.get('source')?.trim() ?? '';
  const sourceUrl = rawSource ? (normalizeWebHubUrl(rawSource) ?? undefined) : undefined;

  if (action === 'import-workflow') {
    const slug = parsed.searchParams.get('slug')?.trim() ?? '';
    if (!VALID_SLUG.test(slug)) return null;
    return {
      kind: 'import-workflow',
      slug,
      ...(sourceUrl ? { sourceUrl } : {}),
    };
  }

  if (action === 'auth') {
    const rawCode = parsed.searchParams.get('code')?.trim() ?? '';
    const rawToken = parsed.searchParams.get('token')?.trim() ?? '';
    const rawEmail = parsed.searchParams.get('email')?.trim() ?? '';
    const code = VALID_AUTH_CREDENTIAL.test(rawCode) ? rawCode : undefined;
    const token = VALID_AUTH_CREDENTIAL.test(rawToken) ? rawToken : undefined;
    if (!code && !token) return null;
    return {
      kind: 'auth',
      ...(code ? { code } : {}),
      ...(token ? { token } : {}),
      ...(rawEmail ? { email: rawEmail } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    };
  }

  return null;
}

/** 从进程启动参数中提取第一条合法的 mkstudio:// 深链。 */
export function extractDeepLinkFromArgv(argv: readonly string[]): StudioDeepLink | null {
  for (const arg of argv) {
    if (typeof arg !== 'string') continue;
    const parsed = parseDeepLinkUrl(arg);
    if (parsed) return parsed;
  }
  return null;
}
