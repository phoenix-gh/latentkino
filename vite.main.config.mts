import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';
export default defineConfig({
  build: {
    rollupOptions: {
      external: [
        'electron',
        'electron-updater',
        'builder-util-runtime',
        ...builtinModules,
        ...builtinModules.map((x) => 'node:' + x),
      ],
    },
  },
});
