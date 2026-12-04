/**
 * 客户端更新共享类型、版本比较、清单解析与安全地址拼接。
 * 本模块不依赖 Node 或 Electron，可在主进程、渲染进程和单元测试中直接复用。
 */

export type UpdateMode = 'nsis-auto' | 'mac-auto' | 'mac-dmg' | 'manual' | 'disabled';

export type UpdateStatus =
  | 'unsupported'
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface UpdateProgress {
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
}

export interface UpdateError {
  code: string;
  message: string;
  details?: string;
}

export interface UpdateSnapshot {
  status: UpdateStatus;
  mode: UpdateMode;
  platform: string;
  arch: string;
  currentVersion: string;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string;
  progress: UpdateProgress | null;
  downloadedPath: string | null;
  installOnQuit: boolean;
  skippedVersion: string | null;
  autoCheck: boolean;
  lastCheckedAt: string | null;
  /** 仅当自动后台检查首次发现未跳过的新版本时递增，用于触发一次性轻提示。 */
  noticeSequence: number;
  error: UpdateError | null;
}

export interface UpdaterApi {
  getState(): Promise<UpdateSnapshot>;
  setAutoCheck(enabled: boolean): Promise<UpdateSnapshot>;
  check(): Promise<UpdateSnapshot>;
  download(): Promise<UpdateSnapshot>;
  cancelDownload(): Promise<UpdateSnapshot>;
  skipVersion(version: string): Promise<UpdateSnapshot>;
  setInstallOnQuit(enabled: boolean): Promise<UpdateSnapshot>;
  installNow(): Promise<{ started: boolean; snapshot: UpdateSnapshot }>;
  revealDownloaded(): Promise<boolean>;
  subscribe(listener: (snapshot: UpdateSnapshot) => void): () => void;
}

export interface ManifestFileEntry {
  url: string;
  sha512: string;
  size?: number;
  blockMapSize?: number;
}

export interface ReleaseManifest {
  version: string;
  files: ManifestFileEntry[];
  path?: string;
  sha512?: string;
  releaseDate?: string;
  releaseNotes?: string;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4].split('.') : [];
  return { major, minor, patch, prerelease };
}

/** 遵循 SemVer 2.0.0 规则比较版本号；无法解析时返回 0。 */
export function compareSemver(leftRaw: string, rightRaw: string): number {
  const left = parseSemver(leftRaw);
  const right = parseSemver(rightRaw);
  if (!left || !right) return 0;
  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;

  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;

  const limit = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < limit; index++) {
    const leftPart = left.prerelease[index];
    const rightPart = right.prerelease[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    if (leftPart === rightPart) continue;
    const leftNumeric = /^\d+$/.test(leftPart);
    const rightNumeric = /^\d+$/.test(rightPart);
    if (leftNumeric && rightNumeric) {
      return Number(leftPart) > Number(rightPart) ? 1 : -1;
    }
    if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    }
    return leftPart > rightPart ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith("'")) {
      return inner.replace(/''/g, "'");
    }
    return inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function parseOptionalNumber(raw: string): number | undefined {
  const value = Number(unquoteYamlScalar(raw));
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * 解析 electron-builder 生成的 latest.yml / latest-mac.yml 清单。
 * 只提取更新需要的字段，避免引入额外运行时 YAML 依赖。
 */
export function parseReleaseManifestYaml(content: string): ReleaseManifest {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const files: ManifestFileEntry[] = [];
  let version = '';
  let topPath: string | undefined;
  let topSha512: string | undefined;
  let releaseDate: string | undefined;
  let releaseNotes: string | undefined;
  let inFiles = false;
  let currentFile: Partial<ManifestFileEntry> | null = null;

  function flushCurrentFile() {
    if (currentFile && currentFile.url && currentFile.sha512) {
      files.push({
        url: currentFile.url,
        sha512: currentFile.sha512,
        ...(currentFile.size !== undefined ? { size: currentFile.size } : {}),
        ...(currentFile.blockMapSize !== undefined
          ? { blockMapSize: currentFile.blockMapSize }
          : {}),
      });
    }
    currentFile = null;
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      flushCurrentFile();
      inFiles = false;
      const separatorIndex = trimmed.indexOf(':');
      if (separatorIndex <= 0) continue;
      const key = trimmed.slice(0, separatorIndex).trim();
      const rest = trimmed.slice(separatorIndex + 1).trim();

      if (key === 'files') {
        inFiles = true;
        continue;
      }

      if (key === 'releaseNotes' && /^[|>][-+]?$/.test(rest)) {
        const blockLines: string[] = [];
        let blockIndent: number | null = null;
        while (index + 1 < lines.length) {
          const nextLine = lines[index + 1];
          const nextTrimmed = nextLine.trim();
          const nextIndent = nextLine.length - nextLine.trimStart().length;
          if (!nextTrimmed) {
            blockLines.push('');
            index++;
            continue;
          }
          if (nextIndent === 0) break;
          if (blockIndent === null) blockIndent = nextIndent;
          blockLines.push(nextLine.slice(Math.min(blockIndent, nextIndent)));
          index++;
        }
        releaseNotes = blockLines.join('\n').trim();
        continue;
      }

      const value = unquoteYamlScalar(rest);
      if (key === 'version') version = value;
      else if (key === 'path') topPath = value;
      else if (key === 'sha512') topSha512 = value;
      else if (key === 'releaseDate') releaseDate = value;
      else if (key === 'releaseNotes') releaseNotes = value;
      continue;
    }

    if (!inFiles) continue;

    if (trimmed.startsWith('- ')) {
      flushCurrentFile();
      currentFile = {};
      const itemRest = trimmed.slice(2).trim();
      const separatorIndex = itemRest.indexOf(':');
      if (separatorIndex > 0) {
        const key = itemRest.slice(0, separatorIndex).trim();
        const value = itemRest.slice(separatorIndex + 1).trim();
        assignFileField(currentFile, key, value);
      }
      continue;
    }

    if (currentFile) {
      const separatorIndex = trimmed.indexOf(':');
      if (separatorIndex > 0) {
        const key = trimmed.slice(0, separatorIndex).trim();
        const value = trimmed.slice(separatorIndex + 1).trim();
        assignFileField(currentFile, key, value);
      }
    }
  }

  flushCurrentFile();

  if (!version || !parseSemver(version)) {
    throw new Error('更新清单缺少有效的版本号。');
  }
  if (files.length === 0 && topPath && topSha512) {
    files.push({ url: topPath, sha512: topSha512 });
  }

  return {
    version,
    files,
    ...(topPath ? { path: topPath } : {}),
    ...(topSha512 ? { sha512: topSha512 } : {}),
    ...(releaseDate ? { releaseDate } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
  };
}

function assignFileField(target: Partial<ManifestFileEntry>, key: string, rawValue: string) {
  if (key === 'url') target.url = unquoteYamlScalar(rawValue);
  else if (key === 'sha512') target.sha512 = unquoteYamlScalar(rawValue);
  else if (key === 'size') target.size = parseOptionalNumber(rawValue);
  else if (key === 'blockMapSize') target.blockMapSize = parseOptionalNumber(rawValue);
}

function matchesArchHint(fileUrl: string, arch: string): boolean {
  const lowered = fileUrl.toLowerCase();
  if (arch === 'arm64') return lowered.includes('arm64');
  if (arch === 'x64') return lowered.includes('x64') || lowered.includes('amd64');
  return lowered.includes(arch.toLowerCase());
}

function hasExplicitOtherArchHint(fileUrl: string, arch: string): boolean {
  const lowered = fileUrl.toLowerCase();
  if (arch === 'arm64') return lowered.includes('x64') || lowered.includes('amd64');
  if (arch === 'x64') return lowered.includes('arm64');
  return false;
}

/** 按当前平台、CPU 架构与更新模式从已验签清单中选出唯一目标安装包。 */
export function selectManifestArtifact(
  manifest: ReleaseManifest,
  options: { platform: string; arch: string; mode: UpdateMode },
): ManifestFileEntry | null {
  const preferredExtension =
    options.platform === 'win32'
      ? '.exe'
      : options.platform === 'darwin'
        ? options.mode === 'mac-auto'
          ? '.zip'
          : '.dmg'
        : '';

  const extensionMatches = preferredExtension
    ? manifest.files.filter((entry) => entry.url.toLowerCase().endsWith(preferredExtension))
    : manifest.files;

  const exactArchMatch = extensionMatches.find((entry) => matchesArchHint(entry.url, options.arch));
  if (exactArchMatch) return exactArchMatch;

  const neutralMatch = extensionMatches.find(
    (entry) => !hasExplicitOtherArchHint(entry.url, options.arch),
  );
  if (neutralMatch) return neutralMatch;

  if (options.platform === 'win32' && manifest.path && manifest.sha512) {
    return { url: manifest.path, sha512: manifest.sha512 };
  }
  return null;
}

/**
 * 将清单中的相对文件名拼接到受信任的更新源根地址下。
 * 拒绝路径穿越、反斜杠与跨源绝对地址，防止清单诱导下载站外文件。
 */
export function resolveSafeUpdateUrl(baseUrl: string, artifactPath: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '') + '/';
  const baseParsed = new URL(normalizedBase);
  const trimmedArtifact = artifactPath.trim();
  if (
    !trimmedArtifact ||
    trimmedArtifact.includes('\\') ||
    trimmedArtifact.startsWith('/') ||
    /^[a-z][a-z0-9+.-]*:/i.test(trimmedArtifact)
  ) {
    throw new Error('更新清单包含非法的文件路径。');
  }
  const segments = trimmedArtifact.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error('更新清单包含非法的文件路径。');
  }
  const resolved = new URL(
    segments.map((segment) => encodeURIComponent(segment)).join('/'),
    baseParsed,
  );
  if (resolved.origin !== baseParsed.origin || !resolved.pathname.startsWith(baseParsed.pathname)) {
    throw new Error('更新文件地址超出允许的更新源范围。');
  }
  return resolved.href;
}

/** 将字节数格式化为可读体积，例如 12.4 MB。 */
export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  const digits = unitIndex === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}
