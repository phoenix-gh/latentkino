module.exports = {
  outDir: process.env.MK_STUDIO_BUILD_DIR || 'out',
  packagerConfig: {
    asar: { unpack: '**/node_modules/onnxruntime-node/**' },
    executableName: 'mk-video-studio',
    name: 'MK Video Studio',
    // 省略扩展名以便 Electron Packager 按目标平台自动匹配 .ico（Windows）与 .icns（macOS）。
    icon: 'resources/icons/icon',
    extraResource: [
      'resources/icons',
      'resources/media-tools',
      'resources/speech',
      ...(require('node:fs').existsSync('resources/colab-oauth.json')
        ? ['resources/colab-oauth.json']
        : []),
    ],
    ignore: [
      /^\/(out|docs|tests|test-results|\.superpowers|scripts|\.cache|src)(\/|$)/,
      /^\/resources\/icons(\/|$)/,
      /^\/resources\/media-tools(\/|$)/,
      /^\/resources\/speech(\/|$)/,
      /^\/resources\/colab-oauth\.json$/,
    ],
  },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: {
        name: 'mk_video_studio',
        setupExe: 'MK-Video-Studio-Setup.exe',
        setupIcon: 'resources/icons/icon.ico',
        noMsi: true,
      },
    },
  ],
  plugins: [
    {
      name: '@electron-forge/plugin-vite',
      config: {
        build: [
          { entry: 'src/main.ts', config: 'vite.main.config.mts', target: 'main' },
          { entry: 'src/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
          { entry: 'src/runner.ts', config: 'vite.runner.config.mts', target: 'main' },
        ],
        renderer: [{ name: 'main_window', config: 'vite.renderer.config.ts' }],
      },
    },
  ],
};
