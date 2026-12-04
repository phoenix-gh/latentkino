/**
 * 准备按平台分目录的 FFmpeg / FFprobe 运行时工具及 SHA-256 清单。
 *
 * 用法：
 * - node scripts/prepare-media-tools.cjs --download-shared
 *   下载并校验官方固定的 Windows FFmpeg 8.1.1 full_build-shared（共享 DLL 版本，体积减半），
 *   解压到 resources/media-tools/win-x64/。
 * - node scripts/prepare-media-tools.cjs --source <bin目录> [--target win-x64|mac-arm64|mac-x64]
 *   从本地已准备好的 bin 目录复制 ffmpeg、ffprobe 及同目录共享库（*.dll / *.dylib）。
 */
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PINNED_WIN_SHARED = {
  version: '8.1.1',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/8.1.1/ffmpeg-8.1.1-full_build-shared.zip',
  archiveSha256: '4296b396bdfd5fbc3dfc75ab4c8703354a56963232d65c4182993543df2d2f45',
  source: 'FFmpeg 8.1.1 full_build-shared by Gyan.dev',
};

function defaultPlatformTarget() {
  const platformName =
    process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform;
  return `${platformName}-${process.arch}`;
}

function parseArguments(argv) {
  const parsed = {
    downloadShared: false,
    sourceDir: '',
    target: defaultPlatformTarget(),
    sourceLabel: '',
  };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--download-shared') {
      parsed.downloadShared = true;
    } else if (token === '--source' && argv[index + 1]) {
      parsed.sourceDir = path.resolve(argv[++index]);
    } else if (token === '--target' && argv[index + 1]) {
      parsed.target = argv[++index];
    } else if (token === '--label' && argv[index + 1]) {
      parsed.sourceLabel = argv[++index];
    }
  }
  return parsed;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function detectVersionFromBinary(binaryPath) {
  const firstLine = cp
    .execFileSync(binaryPath, ['-version'], {
      windowsHide: true,
      env: { ...process.env, PATH: '' },
      encoding: 'utf8',
    })
    .split('\n')[0];
  const match = /version\s+([^\s]+)/.exec(firstLine);
  return match ? match[1] : 'unknown';
}

function findBinDirOnPath(isWindows) {
  const executable = isWindows ? 'ffmpeg.exe' : 'ffmpeg';
  const candidate = (process.env.PATH || '')
    .split(path.delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ''))
    .find((dir) => dir && fs.existsSync(path.join(dir, executable)));
  if (!candidate) {
    throw new Error(
      `未在 PATH 中找到 ${executable}，请传入 --source <目录> 或 --download-shared。`,
    );
  }
  return candidate;
}

async function downloadAndExtractWinShared() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'latentkino-ffmpeg-'));
  const zipPath = path.join(tempRoot, 'ffmpeg-shared.zip');
  const extractDir = path.join(tempRoot, 'extracted');
  console.log(`Downloading ${PINNED_WIN_SHARED.url} ...`);
  const response = await fetch(PINNED_WIN_SHARED.url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`下载 FFmpeg 失败：HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha !== PINNED_WIN_SHARED.archiveSha256) {
    throw new Error(
      `FFmpeg 压缩包 SHA-256 不匹配：期望 ${PINNED_WIN_SHARED.archiveSha256}，实际 ${actualSha}`,
    );
  }
  fs.writeFileSync(zipPath, buffer);
  fs.mkdirSync(extractDir, { recursive: true });
  cp.execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ],
    { windowsHide: true, stdio: 'inherit' },
  );
  const topEntries = fs
    .readdirSync(extractDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory());
  if (topEntries.length !== 1) {
    throw new Error('压缩包目录结构异常，未找到唯一的根目录。');
  }
  const rootDir = path.join(extractDir, topEntries[0].name);
  return {
    tempRoot,
    binDir: path.join(rootDir, 'bin'),
    noticeDir: rootDir,
  };
}

function collectSharedLibraries(sourceDir, isWindows) {
  const extension = isWindows ? '.dll' : '.dylib';
  return fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(extension))
    .map((entry) => entry.name)
    .sort();
}

function copyNotices(targetDir, noticeDir) {
  const rootNotices = path.resolve(__dirname, '../resources/media-tools');
  const candidates = [
    { from: noticeDir ? path.join(noticeDir, 'LICENSE') : '', to: 'FFmpeg-LICENSE.txt' },
    { from: noticeDir ? path.join(noticeDir, 'README.txt') : '', to: 'FFmpeg-README.txt' },
    { from: path.join(rootNotices, 'FFmpeg-LICENSE.txt'), to: 'FFmpeg-LICENSE.txt' },
    { from: path.join(rootNotices, 'FFmpeg-README.txt'), to: 'FFmpeg-README.txt' },
    { from: path.join(rootNotices, 'THIRD-PARTY-NOTICES.txt'), to: 'THIRD-PARTY-NOTICES.txt' },
    { from: path.resolve(__dirname, '../THIRD-PARTY-NOTICES.txt'), to: 'THIRD-PARTY-NOTICES.txt' },
  ];
  const copied = new Set();
  for (const item of candidates) {
    if (copied.has(item.to) || !item.from || !fs.existsSync(item.from)) continue;
    const destination = path.join(targetDir, item.to);
    if (path.resolve(item.from) !== path.resolve(destination)) {
      fs.copyFileSync(item.from, destination);
    }
    copied.add(item.to);
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const isWindows = options.target.startsWith('win-');
  const targetDir = path.resolve(__dirname, '../resources/media-tools', options.target);
  fs.mkdirSync(targetDir, { recursive: true });

  let tempRoot = '';
  let sourceBinDir = options.sourceDir;
  let noticeDir = '';
  let sourceLabel = options.sourceLabel;

  try {
    if (options.downloadShared) {
      if (!isWindows) {
        throw new Error('--download-shared 仅支持 Windows 目标（win-x64）。');
      }
      const downloaded = await downloadAndExtractWinShared();
      tempRoot = downloaded.tempRoot;
      sourceBinDir = downloaded.binDir;
      noticeDir = downloaded.noticeDir;
      sourceLabel = sourceLabel || PINNED_WIN_SHARED.source;
    } else if (!sourceBinDir) {
      sourceBinDir = findBinDirOnPath(isWindows);
      sourceLabel = sourceLabel || 'Locally prepared FFmpeg build';
    } else {
      sourceLabel = sourceLabel || `Prepared from ${sourceBinDir}`;
    }

    // 清理目标目录中旧的可执行文件和动态库，防止混用不同版本的 DLL/dylib。
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const lower = entry.name.toLowerCase();
      if (
        lower === 'ffmpeg' ||
        lower === 'ffprobe' ||
        lower.endsWith('.exe') ||
        lower.endsWith('.dll') ||
        lower.endsWith('.dylib')
      ) {
        fs.rmSync(path.join(targetDir, entry.name), { force: true });
      }
    }

    const executableNames = ['ffmpeg', 'ffprobe'].map((name) => (isWindows ? `${name}.exe` : name));
    const sharedLibraries = collectSharedLibraries(sourceBinDir, isWindows);
    const tools = [];
    const libraries = [];

    for (const file of executableNames) {
      const source = path.join(sourceBinDir, file);
      if (!fs.existsSync(source)) {
        throw new Error(`源目录缺少必需工具：${source}`);
      }
      const dest = path.join(targetDir, file);
      fs.copyFileSync(source, dest);
      if (!isWindows) fs.chmodSync(dest, 0o755);
      const stat = fs.statSync(dest);
      tools.push({
        name: file.replace(/\.exe$/i, ''),
        file,
        sha256: sha256File(dest),
        sizeBytes: stat.size,
        source: sourceLabel,
      });
    }

    for (const file of sharedLibraries) {
      const source = path.join(sourceBinDir, file);
      const dest = path.join(targetDir, file);
      fs.copyFileSync(source, dest);
      const stat = fs.statSync(dest);
      libraries.push({
        file,
        sha256: sha256File(dest),
        sizeBytes: stat.size,
      });
    }

    copyNotices(targetDir, noticeDir);

    const ffmpegPath = path.join(targetDir, isWindows ? 'ffmpeg.exe' : 'ffmpeg');
    const detectedVersion = detectVersionFromBinary(ffmpegPath);
    const totalBytes = [...tools, ...libraries].reduce((sum, item) => sum + item.sizeBytes, 0);
    const manifest = {
      version: options.downloadShared ? PINNED_WIN_SHARED.version : detectedVersion,
      target: options.target,
      linkage: libraries.length > 0 ? 'shared' : 'static',
      preparedAt: new Date().toISOString(),
      tools,
      libraries,
    };
    fs.writeFileSync(
      path.join(targetDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    );
    console.log(
      `Prepared FFmpeg (${options.target}, ${manifest.linkage}): ${tools.length} tools, ${libraries.length} shared libs, total ${(totalBytes / 1048576).toFixed(1)} MiB`,
    );
  } finally {
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
