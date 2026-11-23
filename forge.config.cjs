module.exports = {
  outDir: process.env.MK_STUDIO_BUILD_DIR || 'out',
  packagerConfig: {
    asar: { unpack: '**/node_modules/onnxruntime-node/**' },
    executableName: 'mk-video-studio',
    name: 'MK Video Studio',
    extraResource: [
      'resources/media-tools',
      'resources/speech',
      ...(require('node:fs').existsSync('resources/colab-oauth.json')
        ? ['resources/colab-oauth.json']
        : []),
    ],
    ignore: [
      /^\/(out|docs|tests|test-results|\.superpowers|scripts|\.cache|src)(\/|$)/,
      /^\/resources\/media-tools(\/|$)/,
      /^\/resources\/speech(\/|$)/,
      /^\/resources\/colab-oauth\.json$/,
    ],
  },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      config: { name: 'mk_video_studio', setupExe: 'MK-Video-Studio-Setup.exe', noMsi: true },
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
