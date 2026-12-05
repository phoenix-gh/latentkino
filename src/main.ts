import { app, BrowserWindow, Menu, ipcMain, protocol, safeStorage, shell } from 'electron';
import { join, resolve } from 'node:path';
import {
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  appendFileSync,
  createReadStream,
  statSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { createRunnerHost } from './main/runner-host';
import { createReplaceableRunner } from './main/replaceable-runner';
import { isAllowedMethod } from './shared/api';
import { DesktopFiles } from './main/desktop-files';
import { createDesktopDialogs } from './main/desktop-dialogs';
import { createDevelopmentControl } from './main/development-control';
import { createWorkspaceReadiness } from './main/workspace-readiness';
import { attachContextMenu } from './main/context-menu';
import { createMcpHost } from './main/mcp-host';
import { authorizeColab } from './main/colab-auth';
import { createUpdaterService } from './main/updater';
import { backupDatabaseBeforeUpdate } from './main/database-backup';
import { parsePublicKeyList } from './main/updater-verify';
import type { UpdateMode } from './shared/updater';
import {
  extractDeepLinkFromArgv,
  normalizeWebHubUrl,
  parseDeepLinkUrl,
  type StudioDeepLink,
} from './shared/deep-link';
import {
  formatInterfaceText,
  resolveInterfaceLanguage,
  type InterfaceLanguage,
} from './shared/i18n/language';

function systemLanguages() {
  const testLanguages = process.env.MK_STUDIO_TEST === '1' && process.env.MK_STUDIO_TEST_LOCALES;
  return testLanguages ? testLanguages.split(',') : app.getPreferredSystemLanguages();
}
let interfaceLanguage: InterfaceLanguage;
const nativeText = (source: string) => formatInterfaceText(interfaceLanguage, source);

/** 解析运行时应用图标路径；Windows 使用多分辨率 .ico，其它平台使用透明底 .png。 */
function resolveAppIconPath() {
  const iconsDirectory = app.isPackaged
    ? join(process.resourcesPath, 'icons')
    : join(app.getAppPath(), 'resources', 'icons');
  const iconFileName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const candidatePath = join(iconsDirectory, iconFileName);
  return existsSync(candidatePath) ? candidatePath : undefined;
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'studio-media',
    // corsEnabled：CSS 遮罩图（mask-image）按 CORS 方式加载，需要协议支持并带允许跨源的响应头。
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);
if (process.env.MK_STUDIO_DATA) app.setPath('userData', process.env.MK_STUDIO_DATA);
const single = app.requestSingleInstanceLock();
if (!single) app.quit();
let window: BrowserWindow | undefined;
let host: ReturnType<typeof createReplaceableRunner> | undefined;
let desktopDialogs: ReturnType<typeof createDesktopDialogs> | undefined;
let mcpHost: ReturnType<typeof createMcpHost> | undefined;
let updater: ReturnType<typeof createUpdaterService> | undefined;
let installingUpdate = false;
let startupFailed = false;
let desktopFailure: { title: string; message: string } | null = null;
let workspaceMounted = false;
let pendingDeepLink: StudioDeepLink | null = extractDeepLinkFromArgv(process.argv);

function dispatchDeepLink(link: StudioDeepLink) {
  if (workspaceMounted && window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (link.kind === 'auth') {
      window.webContents.send('studio:event', {
        type: 'account.authCallback',
        code: link.code,
        token: link.token,
        email: link.email,
        sourceUrl: link.sourceUrl,
      });
      return;
    }
    window.webContents.send('studio:event', {
      type: 'hub.importWorkflow',
      slug: link.slug,
      sourceUrl: link.sourceUrl,
    });
    return;
  }
  pendingDeepLink = link;
}

if (single && process.env.MK_STUDIO_TEST !== '1') {
  // 注册 mkstudio:// 与 latentkino:// 协议以支持官网一键唤起桌面端导入工作流。
  for (const scheme of ['mkstudio', 'latentkino']) {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [resolve(process.argv[1])]);
    } else {
      app.setAsDefaultProtocolClient(scheme);
    }
  }
}
const developmentControl = createDevelopmentControl({
  enabled: !app.isPackaged && process.env.MK_STUDIO_DEV_MANAGED === '1',
  transport: {
    get connected() {
      return process.connected === true;
    },
    on: (event, listener) => process.on(event, listener),
    off: (event, listener) => process.off(event, listener),
    send: process.send
      ? (message, callback) => process.send?.(message, callback ?? (() => {}))
      : undefined,
  },
  requestClose: async () => {
    await startup;
    if (desktopDialogs) return desktopDialogs.requestClose();
    if (window && !window.isDestroyed()) window.close();
    else app.quit();
    return true;
  },
  reloadRunner: async () => {
    await startup;
    if (!host) throw new Error('后台任务进程尚未启动。');
    await host.replace();
  },
});
const workspaceReadiness = createWorkspaceReadiness({
  timeoutMs: 30000,
  onTimeout: () => {
    const message = '工作台未能在规定时间内加载，请重新加载。项目和设置仍保留。';
    void showFailure('工作台加载超时', message);
  },
});

async function loadWorkspace() {
  if (!window) return;
  workspaceReadiness.start();
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) await window.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  else await window.loadFile(join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
}

/** 即使工作台尚未启动或已崩溃，也使用应用窗口保留错误信息，不调用系统错误框。 */
async function showFailure(title: string, message: string) {
  workspaceReadiness.complete();
  developmentControl.reportFailure(`${title}：${message}`);
  desktopFailure = { title, message };
  desktopDialogs?.disableGuards();
  if (!window || window.isDestroyed()) {
    window = new BrowserWindow({
      width: 760,
      height: 440,
      title: 'LatentKino',
      icon: resolveAppIconPath(),
      backgroundColor: '#060608',
      webPreferences: {
        additionalArguments: ['--mk-system-languages=' + systemLanguages().join(',')],
        preload: join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
  }
  // 入口或其依赖本身已不可用时，错误页不能再次依赖同一套工作台资源。
  const escapeHtml = (value: string) =>
    value.replace(
      /[&<>"']/g,
      (character) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
    );
  const fallbackHtml = `<!doctype html>
    <html lang="${interfaceLanguage}">
      <head>
        <meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
        <title>LatentKino</title>
        <style>
          body {
            margin: 0;
            background: #060608;
            color: #ececef;
            font: 15px/1.7 system-ui;
            display: grid;
            min-height: 100vh;
            place-items: center;
          }
          main { max-width: 640px; padding: 32px; }
          h1 { font-size: 23px; }
          pre { white-space: pre-wrap; overflow-wrap: anywhere; color: #94949e; }
          button {
            border: 1px solid rgba(255, 255, 255, 0.14);
            border-radius: 7px;
            padding: 8px 18px;
            background: #16161b;
            color: inherit;
            cursor: pointer;
          }
        </style>
      </head>
      <body>
        <main>
          <h1>${escapeHtml(nativeText(title))}</h1>
          <pre>${escapeHtml(nativeText(message))}</pre>
          <p>${nativeText('项目和设置仍保留，可重新加载界面。')}</p>
          <button onclick="window.studio.desktop.recover()">${nativeText('重新加载')}</button>
        </main>
      </body>
    </html>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(fallbackHtml));
  window.show();
}
app.on('second-instance', (_event, argv) => {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
  const link = extractDeepLinkFromArgv(argv);
  if (link) dispatchDeepLink(link);
});
app.on('open-url', (event, url) => {
  event.preventDefault();
  const link = parseDeepLinkUrl(url);
  if (link) dispatchDeepLink(link);
});
const startup = app
  .whenReady()
  .then(async () => {
    if (!single) return;
    interfaceLanguage = resolveInterfaceLanguage('system', systemLanguages());
    ipcMain.on('studio:interface-language', (event, value: unknown) => {
      if (
        event.sender === window?.webContents &&
        event.senderFrame === window.webContents.mainFrame &&
        (value === 'en' || value === 'zh')
      )
        interfaceLanguage = value;
    });
    Menu.setApplicationMenu(null);
    ipcMain.handle('studio:failure', (event) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      )
        return null;
      return desktopFailure;
    });
    ipcMain.handle('studio:loading-failed', (event, message: unknown) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        typeof message !== 'string'
      )
        return;
      workspaceReadiness.complete();
      desktopDialogs?.disableGuards();
      const reason = message.slice(0, 2000);
      desktopFailure = { title: '工作台加载异常', message: reason };
      developmentControl.reportFailure(reason);
    });
    ipcMain.handle('studio:recover', async (event) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      )
        return;
      if (await developmentControl.requestRestart()) return;
      if (startupFailed && MAIN_WINDOW_VITE_DEV_SERVER_URL) {
        await showFailure('开发环境需要重新启动', '请正常关闭当前应用，再重新启动开发环境。');
      } else if (startupFailed) {
        app.relaunch();
        app.quit();
      } else {
        desktopFailure = null;
        await loadWorkspace();
        desktopDialogs?.enableGuards();
      }
    });
    const root = app.getPath('userData');
    mkdirSync(root, { recursive: true });
    const vault = join(root, 'vault.key');
    if (!safeStorage.isEncryptionAvailable()) {
      const encryptionMessage =
        process.platform === 'darwin'
          ? '系统钥匙串加密暂不可用，请解锁 macOS 登录钥匙串后再试。'
          : '系统凭据加密暂不可用，请重新登录系统后再试。';
      throw new Error(encryptionMessage);
    }
    let key: string;
    if (existsSync(vault)) {
      try {
        key = safeStorage.decryptString(readFileSync(vault));
      } catch (error) {
        if (process.platform === 'darwin') {
          throw new Error(
            '无法读取系统钥匙串中的加密凭据。请重新打开 LatentKino，并在 macOS 钥匙串提示中输入登录密码后选择「始终允许」。',
          );
        }
        throw error;
      }
    } else {
      key = randomBytes(32).toString('hex');
      writeFileSync(vault, safeStorage.encryptString(key));
    }
    // 开发时只改后台任务代码，会在原窗口里替换这个进程（见 replaceable-runner）。
    host = createReplaceableRunner(() =>
      createRunnerHost(
        {
          dbPath: join(root, 'studio.sqlite'),
          mediaRoot: join(app.getPath('videos'), 'LatentKino'),
          toolsDir: app.isPackaged
            ? join(process.resourcesPath, 'media-tools')
            : join(app.getAppPath(), 'resources', 'media-tools'),
          key,
        },
        (event) => window?.webContents.send('studio:event', event),
      ),
    );
    await host.ready;
    protocol.handle('studio-media', async (request) => {
      try {
        const id = new URL(request.url).pathname.slice(1);
        const result = await host!.request('_files.resolve', { id });
        if (!result.ok) return new Response('Not found', { status: 404 });
        const { path, file } = result.value,
          size = statSync(path).size,
          range = request.headers.get('range');
        let start = 0,
          end = size - 1,
          status = 200;
        if (range) {
          const match = /^bytes=(\d+)-(\d*)$/.exec(range);
          if (!match)
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${size}` },
            });
          start = Number(match[1]);
          end = match[2] ? Math.min(Number(match[2]), end) : end;
          status = 206;
          if (start > end || start >= size) return new Response(null, { status: 416 });
        }
        const headers: Record<string, string> = {
          'Content-Type': file.mime,
          'Content-Length': String(end - start + 1),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, max-age=3600',
          'Access-Control-Allow-Origin': '*',
        };
        if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
        return new Response(
          request.method === 'HEAD'
            ? null
            : (Readable.toWeb(createReadStream(path, { start, end })) as any),
          { status, headers },
        );
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    const appIconPath = resolveAppIconPath();
    if (process.platform === 'darwin' && !app.isPackaged && appIconPath) {
      app.dock?.setIcon(appIconPath);
    }
    window = new BrowserWindow({
      width: 1680,
      height: 1010,
      minWidth: 1100,
      minHeight: 740,
      title: 'LatentKino',
      icon: appIconPath,
      backgroundColor: '#060608',
      show: false,
      webPreferences: {
        additionalArguments: ['--mk-system-languages=' + systemLanguages().join(',')],
        preload: join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    const files = new DesktopFiles();
    desktopDialogs = createDesktopDialogs(window, host, files, {
      translate: nativeText,
      onReady: () => {
        workspaceMounted = true;
        workspaceReadiness.complete();
        developmentControl.reportReady({
          userDataPath: root,
          dbPath: join(root, 'studio.sqlite'),
        });
        if (pendingDeepLink) {
          const nextLink = pendingDeepLink;
          pendingDeepLink = null;
          dispatchDeepLink(nextLink);
        }
      },
      onLoadStarted: (url) => {
        workspaceMounted = false;
        if (!url.startsWith('data:')) workspaceReadiness.start();
      },
    });
    // 新页面提交后旧撤销栈才确实消失；取消离开时原草稿还会用到这些文件。
    window.webContents.on('did-navigate', () => {
      void host!.request('_editing.releaseWorkspaceDrafts').catch((error) => console.error(error));
    });
    window.on('closed', () => workspaceReadiness.complete());
    const logStartup = (event: string, details: unknown) => {
      try {
        appendFileSync(
          join(root, 'startup.log'),
          JSON.stringify({ time: new Date().toISOString(), event, details }) + '\n',
        );
      } catch {}
    };
    window.once('ready-to-show', () => {
      if (process.env.MK_STUDIO_TEST !== '1') window?.show();
    });
    window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame) logStartup('page-load-failed', { code, description });
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      logStartup('renderer-exited', details);
      void showFailure(
        '界面进程已退出',
        '请重新打开应用。错误原因已写入启动日志，项目和设置仍保留。',
      );
    });
    window.webContents.on('preload-error', (_event, _path, error) =>
      logStartup('preload-failed', { message: error.message }),
    );
    window.webContents.on('before-input-event', (event, input) => {
      if (
        input.type === 'keyDown' &&
        !input.isAutoRepeat &&
        (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))
      ) {
        event.preventDefault();
        window?.webContents.toggleDevTools();
      }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    attachContextMenu(window, nativeText);
    let pendingColabLogin: { controller: AbortController; url?: string } | undefined;
    ipcMain.handle('studio:request', async (event, method: unknown, input: any) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !isAllowedMethod(method)
      )
        return { ok: false, error: { code: 'INVALID_COMMAND', message: '不支持的操作。' } };
      if (method === 'cloud.colabConnect' || method === 'cloud.colabPickDrive') {
        if (input?.action === 'open' || input?.action === 'cancel') {
          if (!pendingColabLogin?.url || pendingColabLogin.url !== input.url)
            return {
              ok: false,
              error: { code: 'COLAB_LINK_EXPIRED', message: '授权链接已失效，请重新连接。' },
            };
          if (input.action === 'open') await shell.openExternal(pendingColabLogin.url);
          else pendingColabLogin.controller.abort();
          return { ok: true, value: null };
        }
        pendingColabLogin?.controller.abort();
        const login: { controller: AbortController; url?: string } = {
          controller: new AbortController(),
        };
        pendingColabLogin = login;
        try {
          const resourcesDir = app.isPackaged
            ? process.resourcesPath
            : join(app.getAppPath(), 'resources');
          const configPath = join(resourcesDir, 'colab-oauth.json');
          if (!existsSync(configPath))
            throw new Error('此版本尚未配置 Google 登录，请联系 Studio 维护者。');
          const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
          const credentials = await authorizeColab(
            config,
            async (url) => {
              login.url = url;
              event.sender.send('studio:event', { type: 'colab.authorizationLink', url });
            },
            login.controller.signal,
            method === 'cloud.colabPickDrive',
          );
          return host!.request(method, credentials);
        } catch (error) {
          return {
            ok: false,
            error: {
              code: 'COLAB_AUTH_FAILED',
              message:
                error instanceof SyntaxError ||
                (error instanceof Error && error.name === 'ZodError')
                  ? '此版本的 Google 登录配置无效，请联系 Studio 维护者。'
                  : error instanceof Error
                    ? error.message
                    : String(error),
            },
          };
        } finally {
          if (pendingColabLogin === login) pendingColabLogin = undefined;
        }
      }
      if (method === 'cloud.colabOpenLocal') {
        const result = await host!.request(method);
        if (!result.ok) return result;
        const url = URL.parse(result.value.url ?? '');
        if (!url || url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
          return { ok: false, error: { code: 'COLAB_TUNNEL', message: '请先连接本地隧道。' } };
        await shell.openExternal(url.href);
        return result;
      }
      if (method === 'cloud.openComfy') {
        const result = await host!.request(method, input);
        if (!result.ok) return result;
        const url = new URL(result.value.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
          return { ok: false, error: { code: 'INVALID_URL', message: '无效的 ComfyUI 地址。' } };
        await shell.openExternal(url.href);
        return { ok: true, value: { opened: true } };
      }
      if (method === 'account.openWeb') {
        const result = await host!.request(method, input);
        if (!result.ok) return result;
        const rawUrl = typeof result.value?.url === 'string' ? result.value.url : '';
        if (!normalizeWebHubUrl(rawUrl))
          return { ok: false, error: { code: 'INVALID_URL', message: '无效的官网地址。' } };
        await shell.openExternal(rawUrl);
        return { ok: true, value: { opened: true, url: rawUrl } };
      }
      if (method === 'images.uploadReferences') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '上传参考图',
          kind: 'open',
          multiple: true,
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, paths: selection.paths };
      }
      if (method === 'images.upload') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '上传素材',
          kind: 'open',
          multiple: true,
          extensions: ['png', 'apng', 'jpg', 'jpeg', 'webp', 'gif'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, type: input.type, paths: selection.paths };
      }
      if (method === 'voices.upload') {
        const selection = await desktopDialogs!.chooseFiles({
          title: input.type === 'sfx' ? '上传音效素材' : '上传 BGM 素材',
          kind: 'open',
          multiple: true,
          extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, type: input.type, paths: selection.paths };
      }
      if (method === 'assets.import') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '导入参考素材',
          kind: 'open',
          extensions: ['png', 'apng', 'jpg', 'jpeg', 'webp', 'gif'],
        });
        if (!selection) return { ok: true, value: null };
        input = {
          assetId: input.assetId,
          path: selection.paths[0],
          draftRevision: input.draftRevision,
        };
      }
      if (method === 'editing.import') {
        const selection = await desktopDialogs!.chooseFiles({
          title: input.kind === 'audio' ? '导入音乐或音效' : '导入视频',
          kind: 'open',
          extensions:
            input.kind === 'audio'
              ? ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']
              : ['mp4', 'webm', 'mov', 'mkv'],
        });
        if (!selection) return { ok: true, value: null };
        input = { videoId: input.videoId, kind: input.kind, path: selection.paths[0] };
      }
      if (method === 'covers.importFont') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '导入封面字体',
          kind: 'open',
          extensions: ['ttf', 'otf'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, path: selection.paths[0] };
      }
      if (method === 'covers.importImage') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '添加封面图片',
          kind: 'open',
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, path: selection.paths[0] };
      }
      if (method === 'covers.importBackground') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '导入封面底图',
          kind: 'open',
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
        });
        if (!selection) return { ok: true, value: null };
        input = {
          videoId: input.videoId,
          expectedRevision: input.expectedRevision,
          platform: input.platform,
          aspectRatio: input.aspectRatio,
          path: selection.paths[0],
        };
      }
      if (method === 'covers.importSample') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '添加参考封面',
          kind: 'open',
          extensions: ['png', 'jpg', 'jpeg', 'webp'],
        });
        if (!selection) return { ok: true, value: null };
        input = { projectId: input.projectId, path: selection.paths[0] };
      }
      if (method === 'editing.importGraphicImage') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '导入图片（logo、徽章等）',
          kind: 'open',
          extensions: ['png', 'apng', 'jpg', 'jpeg', 'webp', 'gif'],
        });
        if (!selection) return { ok: true, value: null };
        input = { videoId: input.videoId, sessionId: input.sessionId, path: selection.paths[0] };
      }
      if (method === 'subtitles.chooseModel') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '选择 whisper.cpp 模型文件',
          kind: 'open',
          extensions: ['bin'],
        });
        if (!selection) return { ok: true, value: null };
        input = { path: selection.paths[0] };
      }
      if (method === 'system.chooseMediaRoot') {
        const selection = await desktopDialogs!.chooseFiles({
          title: '选择媒体存储目录',
          kind: 'directory',
        });
        if (!selection) return { ok: true, value: null };
        input = { path: selection.paths[0] };
      }
      if (method === 'media.saveAs') {
        try {
          const source = await host!.request('_files.resolve', { id: input.fileId });
          if (!source.ok) return source;
          const extension = source.value.path.split('.').at(-1);
          // 调用方可给默认文件名（如单段导出的「视频名-段标题」），扩展名始终按源文件。
          const requestedName =
            typeof input.defaultName === 'string' && input.defaultName.trim()
              ? `${input.defaultName.trim().replace(/\.[^.]*$/, '')}.${extension}`
              : undefined;
          const selected = await desktopDialogs!.chooseFiles({
            title: '导出媒体文件',
            kind: 'save',
            extensions: [extension],
            initialPath: app.getPath('videos'),
            defaultName: requestedName ?? `MK-Video-${Date.now()}.${extension}`,
          });
          if (!selected) return { ok: true, value: null };
          await files.exportFile(source.value.path, selected.paths[0], selected.overwrite);
          return { ok: true, value: { path: selected.paths[0] } };
        } catch {
          return {
            ok: false,
            error: {
              code: 'EXPORT_FAILED',
              message: '未能导出，请检查目录写入权限和文件是否被占用。',
            },
          };
        }
      }
      return host!.request(method, input);
    });
    // 外部 agent 的 MCP 服务在后台启动；失败只记录原因，设置页可查看，不影响应用本身。
    const runner = host;
    mcpHost = createMcpHost({
      userDataPath: root,
      version: app.getVersion(),
      request: (method, input) => runner.request(method, input),
      isTrustedSender: (event) =>
        event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame,
      log: logStartup,
    });
    void mcpHost.start();
    const isTestRun = process.env.MK_STUDIO_TEST === '1';
    const allowedUpdateModes = new Set<UpdateMode>([
      'nsis-auto',
      'mac-auto',
      'mac-dmg',
      'manual',
      'disabled',
    ]);
    const rawModeOverride = process.env.LATENTKINO_UPDATE_MODE as UpdateMode | undefined;
    const modeOverride =
      rawModeOverride && allowedUpdateModes.has(rawModeOverride) ? rawModeOverride : undefined;
    const rawCheckDelay = process.env.LATENTKINO_UPDATE_CHECK_DELAY_MS;
    const parsedCheckDelay = rawCheckDelay !== undefined ? Number(rawCheckDelay) : undefined;
    const configuredPublicKeys = process.env.LATENTKINO_UPDATE_PUBLIC_KEY
      ? parsePublicKeyList(process.env.LATENTKINO_UPDATE_PUBLIC_KEY)
      : undefined;

    const performUpdateBackup = async (targetVersion: string) => {
      try {
        const backupResult = await backupDatabaseBeforeUpdate({
          dbPath: join(root, 'studio.sqlite'),
          backupsDir: join(root, 'backups'),
          targetVersion,
        });
        if (backupResult) {
          logStartup('updater.database-backed-up', backupResult);
        }
      } catch (error) {
        logStartup('updater.database-backup-failed', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    };

    updater = createUpdaterService({
      currentVersion:
        (isTestRun && process.env.LATENTKINO_TEST_CURRENT_VERSION) || app.getVersion(),
      userDataPath: root,
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      isPackaged: app.isPackaged,
      getLanguage: () => interfaceLanguage,
      updateBaseUrl: process.env.LATENTKINO_UPDATE_URL,
      publicKeys: configuredPublicKeys,
      modeOverride,
      forceDirectDownload: isTestRun,
      autoCheckDelayMs:
        parsedCheckDelay !== undefined && Number.isFinite(parsedCheckDelay)
          ? parsedCheckDelay
          : undefined,
      confirmExitForUpdate: async () =>
        desktopDialogs ? desktopDialogs.confirmLeaveForUpdate() : true,
      prepareForInstall: async (targetVersion) => {
        installingUpdate = true;
        quitting = true;
        desktopDialogs?.disableGuards();
        if (window && !window.isDestroyed()) window.close();
        await Promise.resolve(mcpHost?.close()).catch(() => {});
        await host?.shutdown().catch(() => {});
        await performUpdateBackup(targetVersion);
      },
      openDownloadedPath: async (filePath, action) => {
        if (action === 'open') {
          const openError = await shell.openPath(filePath);
          return !openError;
        }
        shell.showItemInFolder(filePath);
        return true;
      },
      quitApp: () => app.quit(),
      ...(isTestRun
        ? {
            onInstallHandoff: (handoff) => {
              writeFileSync(
                join(root, 'updater-handoff.json'),
                JSON.stringify({ ...handoff, handedOffAt: new Date().toISOString() }, null, 2),
                'utf8',
              );
              app.quit();
            },
          }
        : {}),
      onStateChange: (snapshot) => {
        if (window && !window.isDestroyed()) {
          window.webContents.send('studio:updater-event', snapshot);
        }
      },
      log: logStartup,
    });

    ipcMain.handle('studio:updater', async (event, method: unknown, input: any) => {
      if (
        event.sender !== window?.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      ) {
        throw new Error('不支持的更新操作。');
      }
      if (!updater) throw new Error('更新服务尚未初始化。');
      switch (method) {
        case 'getState':
          return updater.getState();
        case 'setAutoCheck':
          return updater.setAutoCheck(Boolean(input?.enabled));
        case 'check':
          return updater.check(true);
        case 'download':
          return updater.download();
        case 'cancelDownload':
          return updater.cancelDownload();
        case 'skipVersion':
          return updater.skipVersion(typeof input?.version === 'string' ? input.version : '');
        case 'setInstallOnQuit':
          return updater.setInstallOnQuit(Boolean(input?.enabled));
        case 'installNow':
          return updater.installNow();
        case 'revealDownloaded':
          return updater.revealDownloaded();
        default:
          throw new Error('不支持的更新操作。');
      }
    });

    await loadWorkspace();
    updater.startSchedule();
  })
  .catch((error) => {
    startupFailed = true;
    void showFailure('LatentKino 启动失败', String(error));
  });
let quitting = false;
app.on('window-all-closed', () => {
  if (!installingUpdate) app.quit();
});
app.on('before-quit', (event) => {
  if (!host || quitting) return;
  event.preventDefault();
  if (window && !window.isDestroyed()) {
    window.close();
    return;
  }
  quitting = true;
  const shouldInstallOnQuit = Boolean(updater?.hasPendingInstallOnQuit());
  const pendingTargetVersion = updater?.getPendingTargetVersion() ?? 'unknown';
  if (shouldInstallOnQuit) installingUpdate = true;
  else updater?.dispose();
  void mcpHost?.close();
  void host
    .shutdown()
    .catch(() => {})
    .then(async () => {
      if (shouldInstallOnQuit && updater) {
        const userDataRoot = app.getPath('userData');
        try {
          await backupDatabaseBeforeUpdate({
            dbPath: join(userDataRoot, 'studio.sqlite'),
            backupsDir: join(userDataRoot, 'backups'),
            targetVersion: pendingTargetVersion,
          });
        } catch {
          // 备份失败不阻塞用户确认的退出安装。
        }
        const handedOff = await updater.finishInstallOnQuit().catch(() => false);
        if (handedOff) return;
      }
      app.quit();
    });
});
