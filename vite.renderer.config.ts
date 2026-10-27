import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { builtinPromptsPlugin } from './scripts/builtin-prompts.mjs';
export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react(), tailwindcss(), builtinPromptsPlugin()],
  cacheDir: '../../.cache/vite/renderer',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  optimizeDeps: {
    // 一次预处理公共组件使用的全部入口，避免开发启动中途重算依赖导致旧请求返回 504。
    include: [
      '@base-ui/react/alert-dialog',
      '@base-ui/react/button',
      '@base-ui/react/dialog',
      '@base-ui/react/menu',
      '@base-ui/react/merge-props',
      '@base-ui/react/select',
      '@base-ui/react/separator',
      '@base-ui/react/tabs',
      '@base-ui/react/use-render',
    ],
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { outDir: '../../.vite/renderer/main_window', emptyOutDir: true },
});
