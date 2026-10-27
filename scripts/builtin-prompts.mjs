/**
 * 把 src/prompts/builtin 下的 Markdown 文件生成为普通 TS 模块（files.generated.ts），
 * 让应用、Vitest 与直接加载源码的 Playwright 测试都能读取内置提示词。
 *
 * - 直接运行：node scripts/builtin-prompts.mjs（或 npm run prompts:build）。
 * - Vite 插件：构建开始时重新生成；监听模式下文件增删改都会重新生成，触发正常重建。
 * 内容没有变化时不写文件，避免重复触发构建。
 */
import { existsSync, readFileSync, readdirSync, statSync, watch, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const BUILTIN_DIRECTORY = join('src', 'prompts', 'builtin');
export const GENERATED_FILE = 'files.generated.ts';

function markdownFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return markdownFiles(path);
    return name.endsWith('.md') && name !== 'README.md' ? [path] : [];
  });
}

/** 生成模块正文；路径统一为 / 分隔，换行统一为 \n，保证不同系统生成结果一致。 */
export function renderBuiltinPrompts(projectRoot = defaultRoot) {
  const directory = join(projectRoot, BUILTIN_DIRECTORY);
  const entries = markdownFiles(directory)
    .map((path) => [
      relative(directory, path).split(sep).join('/'),
      readFileSync(path, 'utf8').replace(/\r\n/g, '\n'),
    ])
    .sort(([first], [second]) => first.localeCompare(second));
  const body = entries
    .map(([path, text]) => `  ${JSON.stringify(path)}: ${JSON.stringify(text)},`)
    .join('\n');
  return `// 由 scripts/builtin-prompts.mjs 根据同目录的 Markdown 文件生成，请勿手工修改。\nexport const BUILTIN_PROMPT_FILES: Record<string, string> = {\n${body}\n};\n`;
}

export function generateBuiltinPrompts(projectRoot = defaultRoot) {
  const target = join(projectRoot, BUILTIN_DIRECTORY, GENERATED_FILE);
  const content = renderBuiltinPrompts(projectRoot);
  if (existsSync(target) && readFileSync(target, 'utf8') === content) return false;
  writeFileSync(target, content);
  return true;
}

let sourceWatcher;

/** 同一进程中多个构建共用一个文件监听，避免重复生成。 */
function watchSources(projectRoot) {
  if (sourceWatcher) return;
  sourceWatcher = watch(
    join(projectRoot, BUILTIN_DIRECTORY),
    { recursive: true },
    (_event, filename) => {
      if (filename && String(filename).endsWith('.md')) generateBuiltinPrompts(projectRoot);
    },
  );
  sourceWatcher.unref?.();
}

export function builtinPromptsPlugin(projectRoot = defaultRoot) {
  return {
    name: 'mk-builtin-prompts',
    buildStart() {
      generateBuiltinPrompts(projectRoot);
      if (this.meta?.watchMode) watchSources(projectRoot);
    },
    configureServer() {
      generateBuiltinPrompts(projectRoot);
      watchSources(projectRoot);
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = generateBuiltinPrompts();
  console.log(changed ? '已更新内置提示词模块。' : '内置提示词模块已是最新。');
}
