/** 桌面 OAuth 使用临时回环端口和 PKCE；授权码和长期凭据只在后台进程间传递。 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { z } from 'zod';
import {
  checkColabGrant,
  COLAB_RUNTIME_SCOPE,
  DRIVE_FILE_SCOPE,
} from '../shared/colab-permissions';

export async function authorizeColab(
  config: unknown,
  presentLink: (url: string) => Promise<void>,
  signal?: AbortSignal,
  pickFiles = false,
) {
  const { installed } = z
    .object({
      installed: z.object({
        client_id: z.string().endsWith('.apps.googleusercontent.com'),
        client_secret: z.string().min(1),
      }),
    })
    .parse(config);
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(24).toString('hex');
  const server = createServer();
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('无法建立 Google 登录回调。');
    const redirect = 'http://127.0.0.1:' + address.port;
    const consent = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    consent.search = new URLSearchParams({
      client_id: installed.client_id,
      redirect_uri: redirect,
      response_type: 'code',
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      access_type: 'offline',
      prompt: 'consent',
      scope: pickFiles
        ? DRIVE_FILE_SCOPE
        : 'openid email ' + COLAB_RUNTIME_SCOPE + ' ' + DRIVE_FILE_SCOPE,
      ...(pickFiles
        ? {
            trigger_onepick: 'true',
            allow_folder_selection: 'true',
            mimetypes: 'application/vnd.google-apps.folder',
          }
        : {}),
    }).toString();
    const authorization = await new Promise<{ code: string; fileIds: string[] }>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Google 授权已超时，请重试。')), 180000);
        const cancel = () => reject(Error('Google 授权已取消。'));
        server.once('close', () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
        });
        if (signal?.aborted) return cancel();
        signal?.addEventListener('abort', cancel, { once: true });
        server.on('request', (request, response) => {
          const callback = URL.parse(request.url ?? '/', redirect);
          if (
            request.method !== 'GET' ||
            callback?.origin !== redirect ||
            callback.pathname !== '/' ||
            callback.searchParams.get('state') !== state
          ) {
            response.writeHead(400).end();
            return;
          }
          const value = callback.searchParams.get('code');
          response
            .writeHead(200, {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store',
            })
            .end('请返回 MK Video Studio 查看授权结果。');
          if (value)
            resolve({
              code: value,
              fileIds: (callback.searchParams.get('picked_file_ids') ?? '')
                .split(',')
                .filter(Boolean),
            });
          else reject(Error('Google 授权已取消。'));
        });
        presentLink(consent.href).catch(reject);
      },
    );
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        ...installed,
        code: authorization.code,
        code_verifier: verifier,
        redirect_uri: redirect,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) throw Error('Google 授权码兑换失败，请检查桌面客户端配置。');
    const tokens = z
      .object({
        access_token: z.string(),
        refresh_token: z.string().optional(),
        scope: z.string().optional(),
      })
      .parse(await response.json());
    if (!pickFiles) checkColabGrant(tokens.scope);
    if (!tokens.refresh_token) throw Error('未获得离线授权，请重新连接 Google 账号。');
    const driveGranted = (tokens.scope ?? consent.searchParams.get('scope') ?? '')
      .split(/\s+/)
      .includes(DRIVE_FILE_SCOPE);
    if (pickFiles) {
      if (!driveGranted || authorization.fileIds.length !== 1)
        throw Error('请选择一个 Drive 工作目录。');
      // 只把 Drive 专用离线授权交给后台，用户选择文件时可能切换 Google 账号。
      const about = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)',
        {
          headers: { Authorization: 'Bearer ' + tokens.access_token },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!about.ok) {
        const body = await about.json().catch(() => null);
        const reason =
          body?.error?.details?.find((item: { reason?: string }) => item?.reason)?.reason ??
          body?.error?.errors?.[0]?.reason;
        const status =
          'Google Drive HTTP ' +
          about.status +
          (typeof reason === 'string' && /^[\w.-]+$/.test(reason) ? ' · ' + reason : '');
        if (reason === 'SERVICE_DISABLED' || reason === 'accessNotConfigured')
          throw Error(
            status + '。请在 OAuth 客户端所属项目启用 Google Drive API，稍后重新选择目录。',
          );
        if (reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' || reason === 'insufficientPermissions')
          throw Error(status + '。请重新选择 Drive 目录，并在 Google 同意页允许文件访问。');
        if (about.status === 401) throw Error(status + '。文件选择授权已失效，请重新选择。');
        throw Error(
          status +
            '。' +
            (typeof body?.error?.message === 'string'
              ? body.error.message
              : 'Google 未返回详细原因，请稍后重试。'),
        );
      }
      const identity = z
        .object({ user: z.object({ emailAddress: z.string() }) })
        .parse(await about.json());
      return {
        ...installed,
        refresh_token: tokens.refresh_token,
        email: identity.user.emailAddress,
        fileIds: authorization.fileIds,
        driveGranted: true,
        sub: undefined,
      };
    }
    const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
      signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
    });
    if (!profile.ok) throw Error('无法确认 Google 账号，请重新授权。');
    const identity = z.object({ sub: z.string(), email: z.string() }).parse(await profile.json());
    return { ...installed, ...identity, driveGranted, refresh_token: tokens.refresh_token };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
