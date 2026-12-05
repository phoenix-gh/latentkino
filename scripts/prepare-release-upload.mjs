/**
 * 发版产物核对、Ed25519 签名与 CDN 暂存脚本（兼容阿里云 OSS 与华为云 OBS）。
 *
 * 用法：
 *   node scripts/prepare-release-upload.mjs --out out --stage out/cdn-stage --key <私钥路径> [--notes docs/release-notes]
 *
 * 严格保证：
 * 1. 清单中声明的每个安装包均存在且 SHA-512 一致；
 * 2. 生成 latest.yml.sig / latest-mac.yml.sig 并通过公钥自检；
 * 3. 输出按“先大文件强缓存、后清单短缓存、最后刷新 CDN”顺序排列的上传命令。
 */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

function parseArgs(argv) {
  const options = {
    outDir: resolve('out'),
    stageDir: resolve('out/cdn-stage'),
    privateKeyPath: '',
    notesDir: '',
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--out' && argv[index + 1]) options.outDir = resolve(argv[++index]);
    else if (arg === '--stage' && argv[index + 1]) options.stageDir = resolve(argv[++index]);
    else if (arg === '--key' && argv[index + 1]) options.privateKeyPath = resolve(argv[++index]);
    else if (arg === '--notes' && argv[index + 1]) options.notesDir = resolve(argv[++index]);
  }
  return options;
}

function sha512Base64(filePath) {
  return createHash('sha512').update(readFileSync(filePath)).digest('base64');
}

function extractManifestFiles(yamlText) {
  const entries = [];
  let inFiles = false;
  let current = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0) {
      if (current) {
        entries.push(current);
        current = null;
      }
      inFiles = trimmed === 'files:';
      continue;
    }
    if (!inFiles) continue;
    if (trimmed.startsWith('- url:')) {
      if (current) entries.push(current);
      current = {
        url: trimmed
          .slice(6)
          .trim()
          .replace(/^['"]|['"]$/g, ''),
        sha512: '',
      };
    } else if (current && trimmed.startsWith('sha512:')) {
      current.sha512 = trimmed
        .slice(7)
        .trim()
        .replace(/^['"]|['"]$/g, '');
    }
  }
  if (current) entries.push(current);
  return entries.filter((entry) => entry.url && entry.sha512);
}

function loadPrivateKey(privateKeyPath) {
  const fromEnv = process.env.LATENTKINO_RELEASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  const pem = fromEnv
    ? fromEnv
    : privateKeyPath && existsSync(privateKeyPath)
      ? readFileSync(privateKeyPath, 'utf8')
      : '';
  if (!pem) {
    throw new Error('请通过 --key 或环境变量 LATENTKINO_RELEASE_PRIVATE_KEY 提供 Ed25519 私钥。');
  }
  return createPrivateKey(pem);
}

function stageRelease(options) {
  const privateKey = loadPrivateKey(options.privateKeyPath);
  const publicKey = createPublicKey(privateKey);
  mkdirSync(options.stageDir, { recursive: true });

  const manifests = ['latest.yml', 'latest-mac.yml'].filter((name) =>
    existsSync(join(options.outDir, name)),
  );
  if (manifests.length === 0) {
    throw new Error(`在 ${options.outDir} 中未找到 latest.yml 或 latest-mac.yml。`);
  }

  const bigFiles = new Set();
  const shortCacheFiles = [];

  for (const manifestName of manifests) {
    const manifestPath = join(options.outDir, manifestName);
    const manifestBytes = readFileSync(manifestPath);
    const entries = extractManifestFiles(manifestBytes.toString('utf8'));
    for (const entry of entries) {
      const artifactName = basename(entry.url);
      const artifactPath = join(options.outDir, artifactName);
      if (!existsSync(artifactPath)) {
        throw new Error(`清单 ${manifestName} 引用的文件不存在：${artifactPath}`);
      }
      const actualSha = sha512Base64(artifactPath);
      if (actualSha !== entry.sha512) {
        throw new Error(`文件 ${artifactName} 的 SHA-512 与 ${manifestName} 不一致。`);
      }
      copyFileSync(artifactPath, join(options.stageDir, artifactName));
      bigFiles.add(artifactName);

      const blockmapName = `${artifactName}.blockmap`;
      const blockmapPath = join(options.outDir, blockmapName);
      if (existsSync(blockmapPath)) {
        copyFileSync(blockmapPath, join(options.stageDir, blockmapName));
        bigFiles.add(blockmapName);
      }
    }

    const signature = sign(null, manifestBytes, privateKey);
    if (!verify(null, manifestBytes, publicKey, signature)) {
      throw new Error(`签名自检失败：${manifestName}`);
    }
    copyFileSync(manifestPath, join(options.stageDir, manifestName));
    writeFileSync(
      join(options.stageDir, `${manifestName}.sig`),
      signature.toString('base64') + '\n',
      'utf8',
    );
    shortCacheFiles.push(manifestName, `${manifestName}.sig`);
  }

  if (options.notesDir && existsSync(options.notesDir)) {
    const stageNotesDir = join(options.stageDir, 'notes');
    mkdirSync(stageNotesDir, { recursive: true });
    for (const suffix of ['zh.md', 'en.md']) {
      const versionMatch = /version:\s*([^\r\n]+)/.exec(
        readFileSync(join(options.outDir, manifests[0]), 'utf8'),
      );
      const version = versionMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '');
      if (!version) continue;
      const noteName = `${version}.${suffix}`;
      const sourceNote = join(options.notesDir, noteName);
      if (existsSync(sourceNote)) {
        copyFileSync(sourceNote, join(stageNotesDir, noteName));
        shortCacheFiles.push(`notes/${noteName}`);
      }
    }
  }

  console.log(`已核对并暂存到：${options.stageDir}`);
  console.log('\n--- 上传顺序说明（阿里云 OSS / 华为云 OBS 通用） ---');
  console.log(
    '1. 先上传带版本号的大文件与 blockmap（长缓存，且在 CDN 侧开启 Range 回源、关闭智能压缩）：',
  );
  for (const file of bigFiles) {
    console.log(`   - ${file}  (Cache-Control: public, max-age=31536000, immutable)`);
  }
  console.log('2. 确认上述文件可通过 CDN 返回 200/206 后，再上传清单、签名与日志（短缓存）：');
  for (const file of shortCacheFiles) {
    console.log(`   - ${file}  (Cache-Control: no-cache, max-age=60)`);
  }
  console.log('3. 最后在阿里云 CDN 或华为云 CDN 主动刷新以下 URL：');
  for (const file of shortCacheFiles) {
    console.log(`   - https://<your-cdn-domain>/releases/stable/${file}`);
  }
}

stageRelease(parseArgs(process.argv.slice(2)));
