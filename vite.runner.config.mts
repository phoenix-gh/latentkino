import { defineConfig } from 'vite';
import { builtinModules, createRequire } from 'node:module';
import { builtinPromptsPlugin } from './scripts/builtin-prompts.mjs';
export default defineConfig({
  // Electron 后台需要 ws 的 Node 入口来设置 SSH 握手头并创建双工流。
  resolve: { alias: { ws: createRequire(import.meta.url).resolve('ws') } },
  // 后台进程读取 src/prompts/builtin 下的内置提示词，构建前同步生成模块并监听文件变化。
  plugins: [builtinPromptsPlugin()],
  build: {
    rollupOptions: {
      external: [
        'electron',
        'onnxruntime-node',
        // ssh2 的可选原生加速模块缺失时会回退到 Node crypto。
        'cpu-features',
        './crypto/build/Release/sshcrypto.node',
        ...builtinModules,
        ...builtinModules.map((x) => 'node:' + x),
      ],
    },
  },
});
