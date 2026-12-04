/**
 * 校验打包后的 LatentKino 桌面应用目录：
 * 1. 核心可执行文件与 app.asar 完整存在；
 * 2. media-tools 中所有工具与共享库 SHA-256 与 manifest.json 一致；
 * 3. 清空 PATH 后可正常执行 ffmpeg/ffprobe，并具备项目依赖的编解码器与滤镜。
 */
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function defaultUnpackedRoot() {
  if (process.platform === 'darwin') {
    const arm64App = path.join(__dirname, '../out/mac-arm64/LatentKino.app');
    if (fs.existsSync(arm64App)) return arm64App;
    return path.join(__dirname, '../out/mac/LatentKino.app');
  }
  return path.join(__dirname, '../out/win-unpacked');
}

function resolvePackagePaths(rootDir) {
  if (process.platform === 'darwin' && rootDir.endsWith('.app')) {
    return {
      executable: path.join(rootDir, 'Contents/MacOS/LatentKino'),
      resourcesDir: path.join(rootDir, 'Contents/Resources'),
    };
  }
  const winExe = path.join(rootDir, 'LatentKino.exe');
  return {
    executable: fs.existsSync(winExe) ? winExe : path.join(rootDir, 'latentkino.exe'),
    resourcesDir: path.join(rootDir, 'resources'),
  };
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function verifyMediaTools(toolsDir) {
  const manifestPath = path.join(toolsDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing media tools manifest: ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const allEntries = [...(manifest.tools || []), ...(manifest.libraries || [])];
  for (const entry of allEntries) {
    const filePath = path.join(toolsDir, entry.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing media tool file: ${filePath}`);
    }
    const actualHash = sha256File(filePath);
    if (actualHash !== entry.sha256) {
      throw new Error(
        `Hash mismatch for ${entry.file}: expected ${entry.sha256}, got ${actualHash}`,
      );
    }
  }

  for (const tool of manifest.tools || []) {
    const filePath = path.join(toolsDir, tool.file);
    const versionOutput = cp.execFileSync(filePath, ['-version'], {
      windowsHide: true,
      env: { ...process.env, PATH: '' },
      encoding: 'utf8',
    });
    console.log(versionOutput.split('\n')[0]);
    if (tool.name === 'ffmpeg') {
      const requiredCapabilities = [
        '--enable-libx264',
        '--enable-libvpx',
        '--enable-libass',
        '--enable-whisper',
      ];
      for (const flag of requiredCapabilities) {
        if (!versionOutput.includes(flag)) {
          throw new Error(`Bundled ffmpeg is missing required build flag: ${flag}`);
        }
      }
    }
  }

  for (const notice of ['FFmpeg-LICENSE.txt', 'FFmpeg-README.txt', 'THIRD-PARTY-NOTICES.txt']) {
    if (!fs.existsSync(path.join(toolsDir, notice))) {
      throw new Error(`Missing notice: ${notice}`);
    }
  }
}

const root = path.resolve(process.argv[2] || defaultUnpackedRoot());
const { executable, resourcesDir } = resolvePackagePaths(root);

for (const required of [executable, path.join(resourcesDir, 'app.asar')]) {
  if (!fs.existsSync(required)) {
    throw new Error(`Missing packaged artifact: ${required}`);
  }
}

verifyMediaTools(path.join(resourcesDir, 'media-tools'));
console.log(
  'Packaged LatentKino application, bundled media tools and notices verified. Desktop behavior is verified separately by Playwright.',
);
