import { build } from 'vite';
import { generateBuiltinPrompts } from './builtin-prompts.mjs';
import tailwindcss from '@tailwindcss/vite';
import { builtinModules, createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
generateBuiltinPrompts();
const root = process.cwd(),
  out = resolve(root, '.cache/e2e-app');
await mkdir(out, { recursive: true });
const { existsSync } = await import('node:fs');
const { symlink } = await import('node:fs/promises');
await mkdir(join(out, 'resources'), { recursive: true });
if (!existsSync(join(out, 'resources/media-tools')))
  await symlink(
    resolve(root, 'resources/media-tools'),
    join(out, 'resources/media-tools'),
    'junction',
  );
for (const name of ['main', 'preload', 'runner'])
  await build({
    configFile: false,
    resolve:
      name === 'runner' ? { alias: { ws: createRequire(import.meta.url).resolve('ws') } } : {},
    define: {
      MAIN_WINDOW_VITE_DEV_SERVER_URL: 'undefined',
      MAIN_WINDOW_VITE_NAME: JSON.stringify('main_window'),
    },
    build: {
      outDir: out,
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: resolve(root, `src/${name}.ts`),
        formats: ['cjs'],
        fileName: () => `${name}.cjs`,
      },
      rollupOptions: {
        external: [
          'electron',
          'onnxruntime-node',
          'cpu-features',
          './crypto/build/Release/sshcrypto.node',
          'electron-updater',
          'builder-util-runtime',
          ...builtinModules,
          ...builtinModules.map((n) => 'node:' + n),
        ],
      },
    },
  });
await build({
  configFile: false,
  plugins: [tailwindcss()],
  resolve: { alias: { '@': resolve(root, 'src') } },
  root: join(root, 'src/renderer'),
  base: './',
  build: { outDir: join(out, 'renderer/main_window'), emptyOutDir: true, minify: false },
});
// main.cjs's packaged path is ../renderer relative to its build directory.
await mkdir(join(out, 'build'), { recursive: true });
const { copyFile } = await import('node:fs/promises');
for (const name of ['main', 'preload', 'runner'])
  await copyFile(join(out, `${name}.cjs`), join(out, 'build', `${name}.cjs`));
await writeFile(
  join(out, 'package.json'),
  JSON.stringify({
    name: 'mk-video-studio-test',
    productName: 'MK Video Studio Tests',
    version: '0.0.0',
    main: 'build/main.cjs',
  }),
);
console.log(`Isolated Electron test app: ${out}`);
