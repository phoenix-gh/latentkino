import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';
import { builtinPromptsPlugin } from './scripts/builtin-prompts.mjs';
export default defineConfig({
  // 后台进程读取 src/prompts/builtin 下的内置提示词，构建前同步生成模块并监听文件变化。
  plugins: [builtinPromptsPlugin()],
  build: {
    rollupOptions: {
      external: [
        'electron',
        'onnxruntime-node',
        ...builtinModules,
        ...builtinModules.map((x) => 'node:' + x),
      ],
    },
  },
});
