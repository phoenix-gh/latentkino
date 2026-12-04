/**
 * 主进程客户端更新服务：
 * - 统一管理 Windows（NSIS 块级增量）与 macOS（已签名原生替换 / 自签应用内下载 DMG）的状态机；
 * - 每次检查更新先以内置 Ed25519 公钥验签清单，再通过 SHA-512 校验安装包，形成完整信任链；
 * - 严格自主升级：不自动下载、不强杀重启，安装前必须通过离开守卫与后台优雅停机。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import type { InterfaceLanguage } from '../shared/i18n/language';
import {
  isNewerVersion,
  parseReleaseManifestYaml,
  resolveSafeUpdateUrl,
  selectManifestArtifact,
  type ManifestFileEntry,
  type ReleaseManifest,
  type UpdateError,
  type UpdateMode,
  type UpdateProgress,
  type UpdateSnapshot,
  type UpdateStatus,
} from '../shared/updater';
import { EMBEDDED_UPDATER_PUBLIC_KEYS } from './updater-public-keys';
import {
  compareSha512Base64,
  parsePublicKeyList,
  verifyFileSha512,
  verifyManifestSignature,
} from './updater-verify';

const DEFAULT_UPDATE_BASE_URL = 'https://dl.latentkino.com/releases/stable';
const DEFAULT_AUTO_CHECK_DELAY_MS = 15_000;
const DEFAULT_AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const MANIFEST_FETCH_TIMEOUT_MS = 15_000;
const NOTES_FETCH_TIMEOUT_MS = 5_000;
const PROGRESS_EMIT_INTERVAL_MS = 150;

interface UpdaterPreferences {
  autoCheck: boolean;
  skippedVersion: string | null;
  lastCheckedAt: string | null;
}

interface VerifiedRelease {
  manifest: ReleaseManifest;
  artifact: ManifestFileEntry;
  artifactUrl: string;
  fileName: string;
}

export interface NativeCancellationToken {
  cancel(): void;
}

export interface NativeAutoUpdaterAdapter {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  autoRunAppAfterInstall: boolean;
  setFeedURL(options: { provider: 'generic'; url: string; channel?: string }): void;
  checkForUpdates(): Promise<{ updateInfo?: { version?: string } } | null>;
  downloadUpdate(cancellationToken: NativeCancellationToken): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  createCancellationToken(): NativeCancellationToken;
  onProgress(listener: (progress: UpdateProgress) => void): () => void;
}

export interface UpdaterServiceOptions {
  currentVersion: string;
  userDataPath: string;
  resourcesPath?: string;
  isPackaged: boolean;
  platform?: string;
  arch?: string;
  getLanguage: () => InterfaceLanguage;
  updateBaseUrl?: string;
  publicKeys?: readonly string[];
  modeOverride?: UpdateMode;
  forceDirectDownload?: boolean;
  autoCheckDelayMs?: number;
  autoCheckIntervalMs?: number;
  fetchImpl?: typeof fetch;
  isMacAppSigned?: () => boolean;
  nativeUpdaterFactory?: () => Promise<NativeAutoUpdaterAdapter | null>;
  confirmExitForUpdate: () => Promise<boolean>;
  prepareForInstall: (targetVersion: string) => Promise<void>;
  openDownloadedPath: (filePath: string, action: 'open' | 'reveal') => Promise<boolean>;
  quitApp: () => void;
  onInstallHandoff?: (info: {
    mode: UpdateMode;
    version: string;
    downloadedPath: string | null;
  }) => Promise<void> | void;
  onStateChange?: (snapshot: UpdateSnapshot) => void;
  log?: (event: string, details: unknown) => void;
}

function defaultPreferences(): UpdaterPreferences {
  return {
    autoCheck: true,
    skippedVersion: null,
    lastCheckedAt: null,
  };
}

function readPreferencesFile(filePath: string): UpdaterPreferences {
  try {
    if (!existsSync(filePath)) return defaultPreferences();
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return {
      autoCheck: typeof parsed?.autoCheck === 'boolean' ? parsed.autoCheck : true,
      skippedVersion: typeof parsed?.skippedVersion === 'string' ? parsed.skippedVersion : null,
      lastCheckedAt: typeof parsed?.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
    };
  } catch {
    return defaultPreferences();
  }
}

async function writePreferencesFile(filePath: string, preferences: UpdaterPreferences) {
  const tempPath = `${filePath}.tmp`;
  await writeFile(tempPath, JSON.stringify(preferences, null, 2) + '\n', 'utf8');
  await rename(tempPath, filePath);
}

function readPackagedFeedUrl(resourcesPath?: string): string | null {
  if (!resourcesPath) return null;
  const configPath = join(resourcesPath, 'app-update.yml');
  if (!existsSync(configPath)) return null;
  try {
    const content = readFileSync(configPath, 'utf8');
    const match = /^\s*url:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(content);
    return match ? match[1].trim().replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

/** 检测当前运行的 macOS 应用是否带有受苹果信任的 Developer ID 签名。 */
export function detectMacDeveloperIdSignature(execPath = process.execPath): boolean {
  if (process.platform !== 'darwin') return false;
  const appMarker = '.app/';
  const markerIndex = execPath.indexOf(appMarker);
  if (markerIndex < 0) return false;
  const bundlePath = execPath.slice(0, markerIndex + 4);
  try {
    const output = execFileSync('codesign', ['-dvv', bundlePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return output.includes('Authority=Developer ID Application:');
  } catch (error) {
    const stderr =
      typeof error === 'object' && error !== null && 'stderr' in error
        ? String((error as { stderr?: unknown }).stderr ?? '')
        : '';
    return stderr.includes('Authority=Developer ID Application:');
  }
}

async function createDefaultNativeUpdater(): Promise<NativeAutoUpdaterAdapter | null> {
  const localRequire = createRequire(__filename);
  const updaterModule = localRequire('electron-updater') as typeof import('electron-updater');
  const runtimeModule = localRequire(
    'builder-util-runtime',
  ) as typeof import('builder-util-runtime');
  const updater = updaterModule.autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.autoRunAppAfterInstall = true;
  updater.logger = null;
  return {
    get autoDownload() {
      return updater.autoDownload;
    },
    set autoDownload(value: boolean) {
      updater.autoDownload = value;
    },
    get autoInstallOnAppQuit() {
      return updater.autoInstallOnAppQuit;
    },
    set autoInstallOnAppQuit(value: boolean) {
      updater.autoInstallOnAppQuit = value;
    },
    get autoRunAppAfterInstall() {
      return updater.autoRunAppAfterInstall;
    },
    set autoRunAppAfterInstall(value: boolean) {
      updater.autoRunAppAfterInstall = value;
    },
    setFeedURL(options) {
      updater.setFeedURL(options);
    },
    checkForUpdates() {
      return updater.checkForUpdates();
    },
    downloadUpdate(cancellationToken) {
      return updater.downloadUpdate(
        cancellationToken as unknown as import('builder-util-runtime').CancellationToken,
      );
    },
    quitAndInstall(isSilent = false, isForceRunAfter = true) {
      updater.quitAndInstall(isSilent, isForceRunAfter);
    },
    createCancellationToken() {
      return new runtimeModule.CancellationToken();
    },
    onProgress(listener) {
      const handleProgress = (info: {
        percent?: number;
        transferred?: number;
        total?: number;
        bytesPerSecond?: number;
      }) => {
        listener({
          percent: Math.max(0, Math.min(100, Number(info.percent ?? 0))),
          transferredBytes: Math.max(0, Number(info.transferred ?? 0)),
          totalBytes: Math.max(0, Number(info.total ?? 0)),
          bytesPerSecond: Math.max(0, Number(info.bytesPerSecond ?? 0)),
        });
      };
      updater.on('download-progress', handleProgress);
      return () => {
        updater.off('download-progress', handleProgress);
      };
    },
  };
}

function resolveUpdateMode(options: {
  isPackaged: boolean;
  platform: string;
  resourcesPath?: string;
  hasExplicitUpdateUrl: boolean;
  modeOverride?: UpdateMode;
  isMacAppSigned: () => boolean;
}): UpdateMode {
  if (options.modeOverride) return options.modeOverride;
  if (!options.isPackaged && !options.hasExplicitUpdateUrl) return 'disabled';
  if (options.platform === 'win32') {
    const hasPackagedConfig = Boolean(
      options.resourcesPath && existsSync(join(options.resourcesPath, 'app-update.yml')),
    );
    if (options.isPackaged && !hasPackagedConfig) return 'manual';
    return 'nsis-auto';
  }
  if (options.platform === 'darwin') {
    return options.isMacAppSigned() ? 'mac-auto' : 'mac-dmg';
  }
  return 'manual';
}

function manifestFileNameForPlatform(platform: string): string {
  return platform === 'darwin' ? 'latest-mac.yml' : 'latest.yml';
}

function sanitizeLocalArtifactName(rawUrl: string): string {
  const leaf = basename(rawUrl.replace(/\\/g, '/'));
  const sanitized = leaf.replace(/[^0-9A-Za-z._-]/g, '_');
  if (!sanitized || sanitized === '.' || sanitized === '..') {
    throw new Error('更新安装包文件名无效。');
  }
  return sanitized;
}

function formatErrorDetails(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function createUpdaterService(options: UpdaterServiceOptions) {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const preferencesPath = join(options.userDataPath, 'updater-preferences.json');
  const updatesDirectory = join(options.userDataPath, 'updates');
  const explicitBaseUrl = options.updateBaseUrl?.trim().replace(/\/+$/, '') || '';
  const updateBaseUrl =
    explicitBaseUrl || readPackagedFeedUrl(options.resourcesPath) || DEFAULT_UPDATE_BASE_URL;
  const publicKeys = parsePublicKeyList(
    options.publicKeys !== undefined ? options.publicKeys : EMBEDDED_UPDATER_PUBLIC_KEYS,
  );
  const mode = resolveUpdateMode({
    isPackaged: options.isPackaged,
    platform,
    resourcesPath: options.resourcesPath,
    hasExplicitUpdateUrl: Boolean(explicitBaseUrl),
    modeOverride: options.modeOverride,
    isMacAppSigned: options.isMacAppSigned ?? (() => detectMacDeveloperIdSignature()),
  });
  const useNativeElectronUpdater =
    options.isPackaged &&
    !options.forceDirectDownload &&
    (mode === 'nsis-auto' || mode === 'mac-auto');

  const preferences = readPreferencesFile(preferencesPath);
  let status: UpdateStatus = mode === 'disabled' ? 'unsupported' : 'idle';
  let verifiedRelease: VerifiedRelease | null = null;
  let releaseDate: string | null = null;
  let releaseNotes = '';
  let progress: UpdateProgress | null = null;
  let downloadedPath: string | null = null;
  let installOnQuit = false;
  let noticeSequence = 0;
  let lastNotifiedVersion: string | null = null;
  let lastError: UpdateError | null = null;
  let activeDownloadAbort: (() => void) | null = null;
  let activeNativeUpdater: NativeAutoUpdaterAdapter | null = null;
  let checkInFlight: Promise<UpdateSnapshot> | null = null;
  let installInFlight = false;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let periodicTimer: ReturnType<typeof setInterval> | undefined;

  function buildSnapshot(): UpdateSnapshot {
    return {
      status,
      mode,
      platform,
      arch,
      currentVersion: options.currentVersion,
      availableVersion: verifiedRelease?.manifest.version ?? null,
      releaseDate,
      releaseNotes,
      progress: progress ? { ...progress } : null,
      downloadedPath,
      installOnQuit,
      skippedVersion: preferences.skippedVersion,
      autoCheck: preferences.autoCheck,
      lastCheckedAt: preferences.lastCheckedAt,
      noticeSequence,
      error: lastError ? { ...lastError } : null,
    };
  }

  function emitState(): UpdateSnapshot {
    const snapshot = buildSnapshot();
    options.onStateChange?.(snapshot);
    return snapshot;
  }

  async function savePreferences() {
    try {
      await mkdir(options.userDataPath, { recursive: true });
      await writePreferencesFile(preferencesPath, preferences);
    } catch (error) {
      options.log?.('updater.preferences-save-failed', { message: formatErrorDetails(error) });
    }
  }

  async function fetchTextOrBuffer(
    url: string,
    timeoutMs: number,
  ): Promise<{ ok: boolean; status: number; buffer: Buffer }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        redirect: 'follow',
        signal: controller.signal,
      });
      const arrayBuffer = await response.arrayBuffer();
      return {
        ok: response.ok,
        status: response.status,
        buffer: Buffer.from(arrayBuffer),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchLocalizedReleaseNotes(
    version: string,
    fallbackNotes: string,
  ): Promise<string> {
    const primaryLanguage = options.getLanguage();
    const candidates = primaryLanguage === 'en' ? ['en', 'zh'] : ['zh', 'en'];
    for (const language of candidates) {
      try {
        const notesUrl = resolveSafeUpdateUrl(updateBaseUrl, `notes/${version}.${language}.md`);
        const result = await fetchTextOrBuffer(notesUrl, NOTES_FETCH_TIMEOUT_MS);
        if (result.ok) {
          const text = result.buffer.toString('utf8').trim();
          if (text) return text;
        }
      } catch {
        continue;
      }
    }
    return fallbackNotes.trim();
  }

  async function findVerifiedCachedDownload(release: VerifiedRelease): Promise<string | null> {
    const candidatePath = join(updatesDirectory, release.fileName);
    if (!existsSync(candidatePath)) return null;
    try {
      const valid = await verifyFileSha512(candidatePath, release.artifact.sha512);
      return valid ? candidatePath : null;
    } catch {
      return null;
    }
  }

  async function cleanupStaleDownloads(keepFileName?: string) {
    if (!existsSync(updatesDirectory)) return;
    try {
      const names = await readdir(updatesDirectory);
      for (const name of names) {
        if (keepFileName && name === keepFileName) continue;
        await rm(join(updatesDirectory, name), { force: true }).catch(() => {});
      }
    } catch {
      // 缓存清理失败不影响主流程。
    }
  }

  async function runCheck(manual: boolean): Promise<UpdateSnapshot> {
    if (mode === 'disabled') return buildSnapshot();
    if (status === 'downloading' || status === 'installing') return buildSnapshot();

    const previousStatus = status;
    if (manual) {
      status = 'checking';
      lastError = null;
      emitState();
    }

    try {
      if (publicKeys.length === 0) {
        const error: UpdateError = {
          code: 'UPDATER_KEY_UNCONFIGURED',
          message: '此版本尚未配置更新验证公钥，暂时无法检查更新。',
        };
        if (manual) {
          status = 'error';
          lastError = error;
          return emitState();
        }
        options.log?.('updater.check-skipped', error);
        return buildSnapshot();
      }

      const manifestName = manifestFileNameForPlatform(platform);
      const manifestUrl = resolveSafeUpdateUrl(updateBaseUrl, manifestName);
      const signatureUrl = resolveSafeUpdateUrl(updateBaseUrl, `${manifestName}.sig`);
      const [manifestResponse, signatureResponse] = await Promise.all([
        fetchTextOrBuffer(manifestUrl, MANIFEST_FETCH_TIMEOUT_MS),
        fetchTextOrBuffer(signatureUrl, MANIFEST_FETCH_TIMEOUT_MS),
      ]);

      if (!manifestResponse.ok) {
        throw Object.assign(new Error(`更新清单请求失败（HTTP ${manifestResponse.status}）。`), {
          code: 'UPDATER_MANIFEST_HTTP',
        });
      }
      if (!signatureResponse.ok) {
        throw Object.assign(new Error(`更新签名请求失败（HTTP ${signatureResponse.status}）。`), {
          code: 'UPDATER_SIGNATURE_MISSING',
        });
      }

      const signatureText = signatureResponse.buffer.toString('utf8');
      const signatureValid = verifyManifestSignature(
        manifestResponse.buffer,
        signatureText,
        publicKeys,
      );
      if (!signatureValid) {
        throw Object.assign(new Error('更新清单安全校验失败，已拒绝本次更新。'), {
          code: 'UPDATER_SIGNATURE_INVALID',
        });
      }

      const manifest = parseReleaseManifestYaml(manifestResponse.buffer.toString('utf8'));
      preferences.lastCheckedAt = new Date().toISOString();
      await savePreferences();

      if (!isNewerVersion(manifest.version, options.currentVersion)) {
        verifiedRelease = null;
        releaseDate = null;
        releaseNotes = '';
        progress = null;
        downloadedPath = null;
        installOnQuit = false;
        lastError = null;
        status = 'up-to-date';
        return emitState();
      }

      const artifact = selectManifestArtifact(manifest, { platform, arch, mode });
      if (!artifact) {
        throw Object.assign(new Error('未找到适配当前系统架构的安装包。'), {
          code: 'UPDATER_ARTIFACT_MISSING',
        });
      }

      const artifactUrl = resolveSafeUpdateUrl(updateBaseUrl, artifact.url);
      const fileName = sanitizeLocalArtifactName(artifact.url);
      const nextRelease: VerifiedRelease = { manifest, artifact, artifactUrl, fileName };
      const notes = await fetchLocalizedReleaseNotes(manifest.version, manifest.releaseNotes ?? '');

      verifiedRelease = nextRelease;
      releaseDate = manifest.releaseDate ?? null;
      releaseNotes = notes;
      lastError = null;

      const cachedPath = await findVerifiedCachedDownload(nextRelease);
      if (cachedPath && !useNativeElectronUpdater) {
        downloadedPath = cachedPath;
        progress = {
          percent: 100,
          transferredBytes: artifact.size ?? 0,
          totalBytes: artifact.size ?? 0,
          bytesPerSecond: 0,
        };
        status = 'downloaded';
      } else {
        // 如果之前已经下载好同一个版本，则保留已下载状态；切换到更新版本时重置下载状态。
        if (previousStatus !== 'downloaded' || downloadedPath === null) {
          downloadedPath = null;
          progress = null;
          installOnQuit = false;
          status = 'available';
        }
      }

      const shouldNotifyUser =
        !manual &&
        preferences.skippedVersion !== manifest.version &&
        lastNotifiedVersion !== manifest.version;
      if (shouldNotifyUser) {
        lastNotifiedVersion = manifest.version;
        noticeSequence += 1;
      }

      return emitState();
    } catch (error) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'UPDATER_CHECK_FAILED';
      const details = formatErrorDetails(error);
      const message =
        code === 'UPDATER_SIGNATURE_INVALID'
          ? '更新清单安全校验失败，已拒绝本次更新。'
          : code === 'UPDATER_SIGNATURE_MISSING'
            ? '更新源缺少安全签名文件，已拒绝本次更新。'
            : code === 'UPDATER_ARTIFACT_MISSING'
              ? '未找到适配当前系统架构的安装包。'
              : '检查更新失败，请检查网络连接后重试。';
      options.log?.('updater.check-failed', { code, details, manual });
      if (manual) {
        status = 'error';
        lastError = { code, message, details };
        return emitState();
      }
      // 后台自动检查遇到网络抖动时不覆盖已有可用状态，也不打扰用户。
      status = previousStatus;
      return buildSnapshot();
    }
  }

  async function check(manual = true): Promise<UpdateSnapshot> {
    if (checkInFlight) return checkInFlight;
    const promise = runCheck(manual).finally(() => {
      if (checkInFlight === promise) checkInFlight = null;
    });
    checkInFlight = promise;
    return promise;
  }

  async function downloadWithDirectStream(release: VerifiedRelease): Promise<string> {
    await mkdir(updatesDirectory, { recursive: true });
    await cleanupStaleDownloads(release.fileName);

    const finalPath = join(updatesDirectory, release.fileName);
    const partPath = `${finalPath}.part`;
    await rm(partPath, { force: true }).catch(() => {});

    const controller = new AbortController();
    activeDownloadAbort = () => controller.abort();

    try {
      const response = await fetchImpl(release.artifactUrl, {
        cache: 'no-store',
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw Object.assign(new Error(`安装包下载失败（HTTP ${response.status}）。`), {
          code: 'UPDATER_DOWNLOAD_HTTP',
        });
      }

      const headerLength = Number(response.headers.get('content-length') ?? 0);
      const totalBytes = headerLength > 0 ? headerLength : Math.max(0, release.artifact.size ?? 0);
      const hash = createHash('sha512');
      const writer = createWriteStream(partPath);
      const reader = response.body.getReader();
      let transferredBytes = 0;
      const startedAt = Date.now();
      let lastEmitAt = 0;

      const writeChunk = (chunk: Uint8Array) =>
        new Promise<void>((resolve, reject) => {
          if (!writer.write(chunk)) {
            writer.once('drain', resolve);
            writer.once('error', reject);
          } else {
            resolve();
          }
        });

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          hash.update(value);
          await writeChunk(value);
          transferredBytes += value.byteLength;
          const now = Date.now();
          if (now - lastEmitAt >= PROGRESS_EMIT_INTERVAL_MS) {
            lastEmitAt = now;
            const elapsedSeconds = Math.max(0.1, (now - startedAt) / 1000);
            progress = {
              percent:
                totalBytes > 0
                  ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100))
                  : 0,
              transferredBytes,
              totalBytes,
              bytesPerSecond: Math.round(transferredBytes / elapsedSeconds),
            };
            emitState();
          }
        }
        await new Promise<void>((resolve, reject) => {
          writer.once('finish', resolve);
          writer.once('error', reject);
          writer.end();
        });
      } catch (error) {
        writer.destroy();
        await reader.cancel().catch(() => {});
        throw error;
      }

      const actualSha512 = hash.digest('base64');
      if (!compareSha512Base64(actualSha512, release.artifact.sha512)) {
        await rm(partPath, { force: true }).catch(() => {});
        throw Object.assign(new Error('安装包完整性校验失败，请重新下载。'), {
          code: 'UPDATER_CHECKSUM_MISMATCH',
        });
      }

      await rename(partPath, finalPath);
      progress = {
        percent: 100,
        transferredBytes,
        totalBytes: totalBytes || transferredBytes,
        bytesPerSecond: 0,
      };
      return finalPath;
    } catch (error) {
      await rm(partPath, { force: true }).catch(() => {});
      throw error;
    } finally {
      activeDownloadAbort = null;
    }
  }

  async function downloadWithNativeUpdater(release: VerifiedRelease): Promise<string> {
    const factory = options.nativeUpdaterFactory ?? createDefaultNativeUpdater;
    const nativeUpdater = await factory();
    if (!nativeUpdater) {
      return downloadWithDirectStream(release);
    }

    nativeUpdater.autoDownload = false;
    nativeUpdater.autoInstallOnAppQuit = false;
    nativeUpdater.autoRunAppAfterInstall = true;
    nativeUpdater.setFeedURL({ provider: 'generic', url: updateBaseUrl, channel: 'latest' });

    const checkResult = await nativeUpdater.checkForUpdates();
    const resolvedVersion = checkResult?.updateInfo?.version;
    if (!resolvedVersion || resolvedVersion !== release.manifest.version) {
      throw Object.assign(new Error('远端更新版本发生变化，请重新检查更新后再下载。'), {
        code: 'UPDATER_VERSION_CHANGED',
      });
    }

    const token = nativeUpdater.createCancellationToken();
    let canceled = false;
    activeDownloadAbort = () => {
      canceled = true;
      token.cancel();
    };
    const unsubscribeProgress = nativeUpdater.onProgress((info) => {
      progress = info;
      emitState();
    });

    try {
      const files = await nativeUpdater.downloadUpdate(token);
      if (canceled) {
        const abortError = new Error('下载已取消。');
        abortError.name = 'AbortError';
        throw abortError;
      }
      const downloadedFile = files[0];
      if (!downloadedFile || !existsSync(downloadedFile)) {
        throw Object.assign(new Error('未找到已下载的安装包文件。'), {
          code: 'UPDATER_DOWNLOAD_MISSING',
        });
      }
      // 用已通过 Ed25519 验签的清单 SHA-512 二次校验本地安装包，防止下载阶段篡改。
      const valid = await verifyFileSha512(downloadedFile, release.artifact.sha512);
      if (!valid) {
        await rm(downloadedFile, { force: true }).catch(() => {});
        throw Object.assign(new Error('安装包完整性校验失败，请重新下载。'), {
          code: 'UPDATER_CHECKSUM_MISMATCH',
        });
      }
      activeNativeUpdater = nativeUpdater;
      progress = {
        percent: 100,
        transferredBytes: release.artifact.size ?? 0,
        totalBytes: release.artifact.size ?? 0,
        bytesPerSecond: 0,
      };
      return downloadedFile;
    } finally {
      unsubscribeProgress();
      activeDownloadAbort = null;
    }
  }

  async function download(): Promise<UpdateSnapshot> {
    if (!verifiedRelease) return buildSnapshot();
    if (status === 'downloading' || status === 'downloaded' || status === 'installing') {
      return buildSnapshot();
    }

    const release = verifiedRelease;
    status = 'downloading';
    lastError = null;
    progress = {
      percent: 0,
      transferredBytes: 0,
      totalBytes: release.artifact.size ?? 0,
      bytesPerSecond: 0,
    };
    emitState();

    try {
      const filePath = useNativeElectronUpdater
        ? await downloadWithNativeUpdater(release)
        : await downloadWithDirectStream(release);
      downloadedPath = filePath;
      status = 'downloaded';
      lastError = null;
      return emitState();
    } catch (error) {
      const isAbort =
        (error instanceof Error &&
          (error.name === 'AbortError' || error.message.toLowerCase().includes('cancel'))) ||
        (typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ABORT_ERR');
      if (isAbort) {
        status = 'available';
        progress = null;
        lastError = null;
        return emitState();
      }
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : 'UPDATER_DOWNLOAD_FAILED';
      const details = formatErrorDetails(error);
      const message =
        code === 'UPDATER_CHECKSUM_MISMATCH'
          ? '安装包完整性校验失败，请重新下载。'
          : code === 'UPDATER_VERSION_CHANGED'
            ? '远端更新版本发生变化，请重新检查更新。'
            : '下载更新失败，请检查网络连接后重试。';
      options.log?.('updater.download-failed', { code, details });
      status = 'error';
      progress = null;
      lastError = { code, message, details };
      return emitState();
    }
  }

  async function cancelDownload(): Promise<UpdateSnapshot> {
    if (status !== 'downloading' || !activeDownloadAbort) return buildSnapshot();
    activeDownloadAbort();
    return buildSnapshot();
  }

  async function skipVersion(version: string): Promise<UpdateSnapshot> {
    const normalized = version.trim();
    if (!normalized) return buildSnapshot();
    preferences.skippedVersion = normalized;
    await savePreferences();
    return emitState();
  }

  async function setAutoCheck(enabled: boolean): Promise<UpdateSnapshot> {
    preferences.autoCheck = Boolean(enabled);
    await savePreferences();
    if (preferences.autoCheck) startSchedule();
    else stopSchedule();
    return emitState();
  }

  async function setInstallOnQuit(enabled: boolean): Promise<UpdateSnapshot> {
    const supported = status === 'downloaded' && (mode === 'nsis-auto' || mode === 'mac-auto');
    installOnQuit = supported ? Boolean(enabled) : false;
    return emitState();
  }

  async function handoffToInstaller(targetVersion: string) {
    if (options.onInstallHandoff) {
      await options.onInstallHandoff({
        mode,
        version: targetVersion,
        downloadedPath,
      });
      return;
    }

    if (useNativeElectronUpdater && activeNativeUpdater) {
      activeNativeUpdater.quitAndInstall(false, true);
      return;
    }

    if (downloadedPath) {
      const action = mode === 'mac-dmg' ? 'open' : 'reveal';
      const opened = await options.openDownloadedPath(downloadedPath, action);
      if (!opened && action === 'open') {
        await options.openDownloadedPath(downloadedPath, 'reveal');
      }
    }
    options.quitApp();
  }

  async function installNow(): Promise<{ started: boolean; snapshot: UpdateSnapshot }> {
    if (status !== 'downloaded' || !verifiedRelease || installInFlight) {
      return { started: false, snapshot: buildSnapshot() };
    }
    installInFlight = true;
    try {
      const confirmed = await options.confirmExitForUpdate();
      if (!confirmed) {
        return { started: false, snapshot: buildSnapshot() };
      }
      status = 'installing';
      installOnQuit = false;
      emitState();

      const targetVersion = verifiedRelease.manifest.version;
      await options.prepareForInstall(targetVersion);
      await handoffToInstaller(targetVersion);
      return { started: true, snapshot: buildSnapshot() };
    } catch (error) {
      const details = formatErrorDetails(error);
      options.log?.('updater.install-failed', { details });
      status = 'error';
      lastError = {
        code: 'UPDATER_INSTALL_FAILED',
        message: '启动安装程序失败，请稍后重试或手动打开安装包。',
        details,
      };
      return { started: false, snapshot: emitState() };
    } finally {
      installInFlight = false;
    }
  }

  async function revealDownloaded(): Promise<boolean> {
    if (!downloadedPath || !existsSync(downloadedPath)) return false;
    return options.openDownloadedPath(downloadedPath, 'reveal');
  }

  function hasPendingInstallOnQuit(): boolean {
    return installOnQuit && status === 'downloaded' && Boolean(verifiedRelease);
  }

  async function finishInstallOnQuit(): Promise<boolean> {
    if (!hasPendingInstallOnQuit() || !verifiedRelease) return false;
    const targetVersion = verifiedRelease.manifest.version;
    installOnQuit = false;
    status = 'installing';
    await handoffToInstaller(targetVersion);
    return true;
  }

  function startSchedule() {
    stopSchedule();
    if (mode === 'disabled' || !preferences.autoCheck) return;
    const delayMs = options.autoCheckDelayMs ?? DEFAULT_AUTO_CHECK_DELAY_MS;
    const intervalMs = options.autoCheckIntervalMs ?? DEFAULT_AUTO_CHECK_INTERVAL_MS;
    startupTimer = setTimeout(() => {
      void check(false);
    }, delayMs);
    if (intervalMs > 0) {
      periodicTimer = setInterval(() => {
        void check(false);
      }, intervalMs);
    }
  }

  function stopSchedule() {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = undefined;
    }
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = undefined;
    }
  }

  function dispose() {
    stopSchedule();
    activeDownloadAbort?.();
  }

  return {
    getState: buildSnapshot,
    startSchedule,
    stopSchedule,
    dispose,
    check,
    download,
    cancelDownload,
    skipVersion,
    setAutoCheck,
    setInstallOnQuit,
    installNow,
    revealDownloaded,
    hasPendingInstallOnQuit,
    finishInstallOnQuit,
    getPendingTargetVersion: () => verifiedRelease?.manifest.version ?? null,
    isInstalling: () => status === 'installing',
  };
}
