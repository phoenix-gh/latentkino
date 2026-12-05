/**
 * 合并多架构 macOS CI 产出的 latest-mac-*.yml 清单为单份统一 latest-mac.yml。
 *
 * 用法：
 *   node scripts/merge-mac-manifests.mjs --out release-in/latest-mac.yml release-in/latest-mac-arm64.yml release-in/latest-mac-x64.yml
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function unquoteScalar(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseManifest(content) {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  const files = [];
  let version = '';
  let pathValue = '';
  let sha512Value = '';
  let releaseDate = '';
  let inFiles = false;
  let current = null;

  function flush() {
    if (current && current.url && current.sha512) {
      files.push(current);
    }
    current = null;
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;

    if (indent === 0) {
      flush();
      inFiles = false;
      const colonIndex = trimmed.indexOf(':');
      if (colonIndex <= 0) continue;
      const key = trimmed.slice(0, colonIndex).trim();
      const rest = trimmed.slice(colonIndex + 1).trim();
      if (key === 'files') {
        inFiles = true;
      } else if (key === 'version') {
        version = unquoteScalar(rest);
      } else if (key === 'path') {
        pathValue = unquoteScalar(rest);
      } else if (key === 'sha512') {
        sha512Value = unquoteScalar(rest);
      } else if (key === 'releaseDate') {
        releaseDate = unquoteScalar(rest);
      }
      continue;
    }

    if (!inFiles) continue;
    if (trimmed.startsWith('- ')) {
      flush();
      current = {};
      const itemRest = trimmed.slice(2).trim();
      const colonIndex = itemRest.indexOf(':');
      if (colonIndex > 0) {
        const key = itemRest.slice(0, colonIndex).trim();
        const value = unquoteScalar(itemRest.slice(colonIndex + 1));
        current[key] = value;
      }
    } else if (current) {
      const colonIndex = trimmed.indexOf(':');
      if (colonIndex > 0) {
        const key = trimmed.slice(0, colonIndex).trim();
        const value = unquoteScalar(trimmed.slice(colonIndex + 1));
        current[key] = value;
      }
    }
  }
  flush();

  if (!version) {
    throw new Error('macOS 更新清单缺少 version 字段。');
  }
  return { version, files, path: pathValue, sha512: sha512Value, releaseDate };
}

function serializeManifest(manifest) {
  const lines = [`version: ${manifest.version}`, 'files:'];
  for (const entry of manifest.files) {
    lines.push(`  - url: ${entry.url}`);
    lines.push(`    sha512: ${entry.sha512}`);
    if (entry.size !== undefined && entry.size !== '') {
      lines.push(`    size: ${entry.size}`);
    }
    if (entry.blockMapSize !== undefined && entry.blockMapSize !== '') {
      lines.push(`    blockMapSize: ${entry.blockMapSize}`);
    }
  }
  if (manifest.path) lines.push(`path: ${manifest.path}`);
  if (manifest.sha512) lines.push(`sha512: ${manifest.sha512}`);
  if (manifest.releaseDate) lines.push(`releaseDate: '${manifest.releaseDate}'`);
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  let outPath = '';
  const inputs = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--out' && argv[index + 1]) {
      outPath = resolve(argv[++index]);
    } else if (!arg.startsWith('-')) {
      inputs.push(resolve(arg));
    }
  }
  if (!outPath || inputs.length === 0) {
    throw new Error(
      '用法：node scripts/merge-mac-manifests.mjs --out <输出路径> <清单1> [清单2 ...]',
    );
  }
  return { outPath, inputs };
}

const { outPath, inputs } = parseArgs(process.argv.slice(2));
const parsedList = inputs.map((filePath) => parseManifest(readFileSync(filePath, 'utf8')));
const expectedVersion = parsedList[0].version;
const mergedFiles = [];
const seenUrls = new Set();

for (const parsed of parsedList) {
  if (parsed.version !== expectedVersion) {
    throw new Error(`待合并的 macOS 清单版本号不一致：${expectedVersion} vs ${parsed.version}`);
  }
  for (const entry of parsed.files) {
    if (seenUrls.has(entry.url)) continue;
    seenUrls.add(entry.url);
    mergedFiles.push(entry);
  }
}

const primaryZip =
  mergedFiles.find((item) => item.url.includes('arm64') && item.url.endsWith('.zip')) ||
  mergedFiles.find((item) => item.url.endsWith('.zip')) ||
  mergedFiles[0];

const merged = {
  version: expectedVersion,
  files: mergedFiles,
  path: primaryZip?.url || parsedList[0].path,
  sha512: primaryZip?.sha512 || parsedList[0].sha512,
  releaseDate: parsedList[0].releaseDate || new Date().toISOString(),
};

writeFileSync(outPath, serializeManifest(merged), 'utf8');
console.log(
  `已合并 ${inputs.length} 份 macOS 清单（version=${merged.version}，共 ${mergedFiles.length} 个文件）→ ${outPath}`,
);
