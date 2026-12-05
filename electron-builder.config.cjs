/**
 * LatentKino 的 electron-builder 跨平台打包与分发配置。
 * - Windows x64：无商业签名 NSIS 安装包 + blockmap 块级增量。
 * - macOS arm64 / x64：分开出包，无证书时 ad-hoc 自签过渡；补齐 Apple Developer ID 后自动启用原生更新。
 */
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = __dirname;
const updateBaseUrl = (
  process.env.LATENTKINO_UPDATE_URL || 'https://dl.latentkino.com/releases/stable'
).replace(/\/+$/, '');
const hasAppleSigningConfig = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
const macTargetArches = (process.env.LATENTKINO_MAC_ARCH || 'arm64,x64')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

/** 平台工具目录优先使用 <os>-<arch> 子目录，过渡期在 Windows x64 兼容旧扁平目录。 */
function resolveMediaToolsFrom() {
  const winScopedDir = path.join(projectRoot, 'resources', 'media-tools', 'win-x64');
  if (process.platform === 'win32' && !fs.existsSync(winScopedDir)) {
    return 'resources/media-tools';
  }
  return 'resources/media-tools/${os}-${arch}';
}

function resolveWhisperFrom() {
  const winScopedDir = path.join(projectRoot, 'resources', 'speech', 'whisper', 'win-x64');
  if (process.platform === 'win32' && !fs.existsSync(winScopedDir)) {
    return 'resources/speech/whisper';
  }
  return 'resources/speech/whisper/${os}-${arch}';
}

const extraResources = [
  { from: 'resources/icons', to: 'icons' },
  {
    from: resolveMediaToolsFrom(),
    to: 'media-tools',
    filter: ['**/*', '!.gitkeep'],
  },
  {
    from: 'resources/speech/silero-vad.onnx',
    to: 'speech/silero-vad.onnx',
  },
  {
    from: resolveWhisperFrom(),
    to: 'speech/whisper',
    filter: ['**/*', '!.gitkeep', '!README.md'],
  },
];

if (fs.existsSync(path.join(projectRoot, 'resources', 'colab-oauth.json'))) {
  extraResources.push({
    from: 'resources/colab-oauth.json',
    to: 'colab-oauth.json',
  });
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.latentkino.app',
  productName: 'LatentKino',
  copyright: 'Copyright © 2026 LatentKino',
  compression: 'maximum',
  asar: true,
  asarUnpack: ['**/node_modules/onnxruntime-node/**'],
  directories: {
    output: process.env.MK_STUDIO_BUILD_DIR || 'out',
  },
  files: [
    '.vite/build/**/*',
    '.vite/renderer/**/*',
    'package.json',
    '!**/node_modules/*/{CHANGELOG.md,README.md,README,readme.md,readme}',
  ],
  extraResources,
  protocols: [
    {
      name: 'LatentKino',
      schemes: ['mkstudio', 'latentkino'],
    },
  ],
  publish: [
    {
      provider: 'generic',
      url: updateBaseUrl,
      channel: 'latest',
    },
  ],
  win: {
    icon: 'resources/icons/icon.ico',
    artifactName: 'LatentKino-${version}-win-${arch}.${ext}',
    target: [{ target: 'nsis', arch: ['x64'] }],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'LatentKino',
    uninstallDisplayName: 'LatentKino',
    differentialPackage: true,
    deleteAppDataOnUninstall: false,
    installerIcon: 'resources/icons/icon.ico',
    uninstallerIcon: 'resources/icons/icon.ico',
  },
  mac: {
    icon: 'resources/icons/icon.icns',
    category: 'public.app-category.video',
    artifactName: 'LatentKino-${version}-mac-${arch}.${ext}',
    target: [
      { target: 'dmg', arch: macTargetArches },
      { target: 'zip', arch: macTargetArches },
    ],
    identity: hasAppleSigningConfig ? process.env.CSC_NAME : null,
    hardenedRuntime: hasAppleSigningConfig,
    gatekeeperAssess: false,
  },
  dmg: {
    title: 'LatentKino ${version}',
  },
};
