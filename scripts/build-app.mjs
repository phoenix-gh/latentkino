/**
 * 生产环境 Vite 构建入口：产出 main、preload、runner 三个 CommonJS 产物与 renderer 静态资源。
 * 供 electron-builder 打包前调用；开发模式与 E2E 测试各自保留独立入口。
 */
import { build } from 'vite';
import { builtinModules, createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateBuiltinPrompts } from './builtin-prompts.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const buildDirectory = resolve(projectRoot, '.vite', 'build');
const requireFromRoot = createRequire(import.meta.url);

const NODE_BUILTINS = [
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
];

const TARGET_EXTERNALS = {
  main: ['electron', 'electron-updater', 'builder-util-runtime', ...NODE_BUILTINS],
  preload: ['electron', ...NODE_BUILTINS],
  runner: [
    'electron',
    'onnxruntime-node',
    'cpu-features',
    './crypto/build/Release/sshcrypto.node',
    ...NODE_BUILTINS,
  ],
};

async function buildNodeTarget(targetName) {
  await build({
    configFile: resolve(projectRoot, `vite.${targetName}.config.mts`),
    root: projectRoot,
    mode: 'production',
    resolve: targetName === 'runner' ? { alias: { ws: requireFromRoot.resolve('ws') } } : undefined,
    define: {
      MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined',
      MAIN_WINDOW_VITE_NAME: JSON.stringify('main_window'),
    },
    build: {
      outDir: buildDirectory,
      emptyOutDir: targetName === 'main',
      sourcemap: false,
      lib: {
        entry: resolve(projectRoot, 'src', `${targetName}.ts`),
        formats: ['cjs'],
        fileName: () => `${targetName}.cjs`,
      },
      rollupOptions: {
        external: TARGET_EXTERNALS[targetName],
      },
    },
  });
}

async function buildRendererTarget() {
  await build({
    configFile: resolve(projectRoot, 'vite.renderer.config.ts'),
    mode: 'production',
  });
}

async function main() {
  generateBuiltinPrompts();
  for (const targetName of ['main', 'preload', 'runner']) {
    await buildNodeTarget(targetName);
  }
  await buildRendererTarget();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
