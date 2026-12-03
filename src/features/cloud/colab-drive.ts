/** Drive API 只管理该用户授权给 Studio 的文件。上传会话由桌面端创建，运行时直接向 Drive 传数据。 */
import { z } from 'zod';
import { StudioError } from '../../shared/domain';
import { DRIVE_FILE_SCOPE } from '../../shared/colab-permissions';

export const driveId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const metadata = z.object({
  id: driveId,
  name: z.string(),
  size: z.string().regex(/^\d+$/),
  md5Checksum: z.string().regex(/^[a-f0-9]{32}$/i),
});
export type DriveFile = z.infer<typeof metadata>;
type DriveWorkspace = {
  id: string;
  name: string;
  snapshots: string;
};
export const pickerCredentials = z.object({
  client_id: z.string(),
  client_secret: z.string(),
  refresh_token: z.string(),
  email: z.string(),
  fileIds: z.array(driveId).length(1),
});
export type PickerCredentials = z.infer<typeof pickerCredentials>;

export type DriveTokenGrant = {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
};

export async function driveOnlyToken(account: PickerCredentials): Promise<DriveTokenGrant> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: account.client_id,
      client_secret: account.client_secret,
      refresh_token: account.refresh_token,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const errorCode = typeof body?.error === 'string' ? body.error : '';
    if (
      response.status === 401 ||
      errorCode === 'invalid_grant' ||
      errorCode === 'unauthorized_client'
    )
      throw new StudioError('DRIVE_AUTH', 'Drive 文件授权已失效，请重新选择工作目录。');
    throw new StudioError(
      'DRIVE_HTTP',
      '刷新 Drive 令牌失败（' + response.status + '），请稍后重试。',
    );
  }
  const grant = z
    .object({
      access_token: z.string(),
      expires_in: z.number().optional(),
      refresh_token: z.string().optional(),
      scope: z.string().optional(),
    })
    .parse(await response.json());
  // 这份专用授权来自只请求 drive.file 的文件选择器。拒绝向运行时发送额外账号权限。
  if (grant.scope && grant.scope.trim() !== DRIVE_FILE_SCOPE)
    throw new StudioError('DRIVE_SCOPE', 'Drive 文件选择授权范围异常，请重新选择工作目录。');
  const ttlSeconds = Math.max(60, (grant.expires_in ?? 3600) - 60);
  return {
    accessToken: grant.access_token,
    expiresAt: Date.now() + ttlSeconds * 1000,
    refreshToken: grant.refresh_token,
  };
}
export class ColabDrive {
  constructor(private token: (forceRefresh?: boolean) => Promise<string>) {}
  private async fetchWithRetry(url: string, init: RequestInit = {}) {
    const send = async (forceRefresh: boolean) =>
      fetch(url, {
        ...init,
        headers: { ...init.headers, Authorization: 'Bearer ' + (await this.token(forceRefresh)) },
        signal: init.signal ?? AbortSignal.timeout(20000),
      });
    const first = await send(false);
    // 访问令牌可能因本机休眠或提前失效返回 401，强制刷新一次令牌后再重试。
    if (first.status === 401) return send(true);
    return first;
  }
  private async request(url: string, init: RequestInit = {}) {
    const response = await this.fetchWithRetry(url, init);
    if (!response.ok)
      throw new StudioError(
        'DRIVE_HTTP',
        'Drive 请求失败（' + response.status + '），请检查 Drive API、文件权限或存储空间。',
      );
    return response;
  }
  async file(id: string) {
    const response = await this.request(
      'https://www.googleapis.com/drive/v3/files/' +
        driveId.parse(id) +
        '?fields=id,name,size,md5Checksum,trashed',
    );
    const body = await response.json();
    if (body.trashed || !metadata.safeParse(body).success)
      throw new StudioError('DRIVE_FILE', '请选择可下载的快照文件。');
    return metadata.parse(body);
  }
  async generateId() {
    const response = await this.request(
      'https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive',
    );
    return driveId.parse((await response.json()).ids[0]);
  }
  async download(id: string) {
    // 超时只约束建立连接。快照常有数 GB，响应体交给 SSH 流按背压传输。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      return await this.request(
        'https://www.googleapis.com/drive/v3/files/' + driveId.parse(id) + '?alt=media',
        { signal: controller.signal },
      );
    } finally {
      clearTimeout(timer);
    }
  }
  private async folder(name: string, parent: string) {
    const query = new URLSearchParams({
      q:
        "trashed = false and mimeType = 'application/vnd.google-apps.folder' and name = '" +
        name.replaceAll('\\', '\\\\').replaceAll("'", "\\'") +
        "' and '" +
        parent +
        "' in parents",
      fields: 'files(id)',
      pageSize: '2',
    });
    const listed = await this.request('https://www.googleapis.com/drive/v3/files?' + query);
    const matches = z
      .object({ files: z.array(z.object({ id: driveId })) })
      .parse(await listed.json()).files;
    if (matches.length > 1)
      throw new StudioError('DRIVE_FOLDER', 'Drive 中存在多个同名目录：' + name);
    if (matches[0]) return matches[0].id;
    const created = await this.request('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        parents: [parent],
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    return driveId.parse((await created.json()).id);
  }
  async workspace(id: string): Promise<DriveWorkspace> {
    const response = await this.request(
      'https://www.googleapis.com/drive/v3/files/' +
        driveId.parse(id) +
        '?fields=id,name,mimeType,trashed,capabilities(canAddChildren)',
    );
    const root = z
      .object({
        id: driveId,
        name: z.string(),
        mimeType: z.string(),
        trashed: z.boolean(),
        capabilities: z.object({ canAddChildren: z.boolean() }),
      })
      .parse(await response.json());
    if (
      root.trashed ||
      root.mimeType !== 'application/vnd.google-apps.folder' ||
      !root.capabilities.canAddChildren
    )
      throw new StudioError('DRIVE_FOLDER', '请选择一个可以写入的 Drive 目录。');
    const snapshots = await this.folder('ComfyUI_Snapshot', id);
    return { id, name: root.name, snapshots };
  }
  /** 首次授权后在网盘根目录自动查找或创建默认工作目录，避免再走一次文件选择器授权。 */
  async defaultWorkspace(name = 'MVS-ComfyUI'): Promise<DriveWorkspace> {
    const id = await this.folder(name, 'root');
    const snapshots = await this.folder('ComfyUI_Snapshot', id);
    return { id, name, snapshots };
  }
  private async children(parent: string) {
    const entry = z.object({
      id: driveId,
      name: z.string(),
      mimeType: z.string(),
      size: z.string().optional(),
      md5Checksum: z.string().optional(),
      modifiedTime: z.string(),
    });
    const files: Array<z.infer<typeof entry>> = [];
    const params = new URLSearchParams({
      q: "'" + driveId.parse(parent) + "' in parents and trashed = false",
      fields: 'nextPageToken,files(id,name,mimeType,size,md5Checksum,modifiedTime)',
      pageSize: '1000',
    });
    while (true) {
      const response = await this.request('https://www.googleapis.com/drive/v3/files?' + params);
      const page = z
        .object({ files: z.array(entry), nextPageToken: z.string().optional() })
        .parse(await response.json());
      files.push(...page.files);
      if (!page.nextPageToken) return files;
      params.set('pageToken', page.nextPageToken);
    }
  }
  async modelLocation(root: string, category: string, name: string) {
    const workspace = await this.folder('ComfyUI_Workspace', root);
    const models = await this.folder('models', workspace);
    let parent = await this.folder(category, models);
    const parts = name.split('/');
    const filename = parts.pop()!;
    for (const part of parts) parent = await this.folder(part, parent);
    const matches = (await this.children(parent)).filter(
      (file) => file.name === filename && Number(file.size) > 0 && metadata.safeParse(file).success,
    );
    if (matches.length > 1) throw new StudioError('DRIVE_FILE', '缓存目录存在同名模型：' + name);
    return { parent, file: matches.length ? metadata.parse(matches[0]) : undefined };
  }
  async inventory(workspace: DriveWorkspace) {
    const snapshots = (await this.children(workspace.snapshots)).filter(
      (file) =>
        file.name === 'ComfyUI_bundle.tar.zst' &&
        Number(file.size) > 0 &&
        metadata.safeParse(file).success,
    );
    snapshots.sort(
      (left, right) =>
        right.modifiedTime.localeCompare(left.modifiedTime) || right.id.localeCompare(left.id),
    );
    return { snapshot: snapshots[0] ? metadata.parse(snapshots[0]) : undefined };
  }
  async uploadUrl(id: string, name: string, size: number, parent: string) {
    const response = await this.request(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,md5Checksum',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Upload-Content-Length': String(size),
          'X-Upload-Content-Type': 'application/octet-stream',
        },
        body: JSON.stringify({ id, name, parents: [parent] }),
      },
    );
    const url = URL.parse(response.headers.get('Location') ?? '');
    if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.googleapis.com'))
      throw new StudioError('DRIVE_UPLOAD', 'Drive 返回了无效的上传地址。');
    return url.href;
  }
  async existing(id: string) {
    const response = await this.fetchWithRetry(
      'https://www.googleapis.com/drive/v3/files/' +
        driveId.parse(id) +
        '?fields=id,name,size,md5Checksum,trashed',
    );
    if (response.status === 404) return undefined;
    if (!response.ok)
      throw new StudioError('DRIVE_HTTP', '无法确认 Drive 文件（' + response.status + '）。');
    const file = await response.json();
    return file.trashed ? undefined : metadata.parse(file);
  }
}
