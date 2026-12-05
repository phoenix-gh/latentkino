/**
 * 从官方发行包或本地目录准备并校验 Windows Whisper CLI 运行时工具。
 *
 * 用法：
 * - node scripts/prepare-whisper-tools.cjs --download [--target win-x64]
 *   自动下载 manifest.json 固定的官方 whisper-bin-x64.zip，核对压缩包与全部文件 SHA-256 后写入目标目录。
 * - node scripts/prepare-whisper-tools.cjs [解压目录/Release] [--target win-x64]
 *   校验并复制本地已解压文件；不传源目录时仅校验当前目录已有文件。
 */
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const baseDirectory = path.resolve(__dirname, '../resources/speech/whisper');
const manifest = JSON.parse(fs.readFileSync(path.join(baseDirectory, 'manifest.json'), 'utf8'));

function parseArguments(argv) {
  const parsed = {
    download: false,
    target: '',
    sourceDirectory: '',
  };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--download') {
      parsed.download = true;
    } else if (token === '--target' && argv[index + 1]) {
      parsed.target = argv[++index];
    } else if (!token.startsWith('-') && !parsed.sourceDirectory) {
      parsed.sourceDirectory = path.resolve(token);
    }
  }
  return parsed;
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function findDirectoryContaining(rootDir, targetFileName) {
  if (fs.existsSync(path.join(rootDir, targetFileName))) {
    return rootDir;
  }
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const found = findDirectoryContaining(path.join(rootDir, entry.name), targetFileName);
    if (found) return found;
  }
  return '';
}

async function downloadAndExtractArchive() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'latentkino-whisper-'));
  const zipPath = path.join(tempRoot, 'whisper-bin-x64.zip');
  const extractDir = path.join(tempRoot, 'extracted');
  console.log(`Downloading ${manifest.source} ...`);
  const response = await fetch(manifest.source, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error(`下载 Whisper 发行包失败：HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const actualArchiveHash = sha256Buffer(buffer);
  if (actualArchiveHash !== manifest.archiveSha256) {
    throw new Error(
      `Whisper 发行包 SHA-256 不匹配：期望 ${manifest.archiveSha256}，实际 ${actualArchiveHash}`,
    );
  }
  fs.writeFileSync(zipPath, buffer);
  fs.mkdirSync(extractDir, { recursive: true });
  cp.execFileSync('tar', ['-xf', zipPath, '-C', extractDir], {
    windowsHide: true,
    stdio: 'inherit',
  });
  const matchedDir = findDirectoryContaining(extractDir, 'whisper-cli.exe');
  if (!matchedDir) {
    throw new Error(`解压后的 Whisper 发行包中未找到 whisper-cli.exe：${extractDir}`);
  }
  return {
    tempRoot,
    sourceDirectory: matchedDir,
  };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const destination = options.target ? path.join(baseDirectory, options.target) : baseDirectory;
  fs.mkdirSync(destination, { recursive: true });

  let tempRoot = '';
  let sourceDirectory = options.sourceDirectory || destination;

  try {
    if (options.download) {
      const downloaded = await downloadAndExtractArchive();
      tempRoot = downloaded.tempRoot;
      sourceDirectory = downloaded.sourceDirectory;
    }

    const verifiedFiles = Object.entries(manifest.files).map(([name, expectedHash]) => {
      const source = path.join(sourceDirectory, name);
      if (!fs.existsSync(source)) {
        throw new Error(`缺少 Whisper 工具文件：${source}`);
      }
      const content = fs.readFileSync(source);
      const hash = sha256Buffer(content);
      if (hash !== expectedHash) {
        throw new Error(
          `Whisper 工具 SHA-256 不匹配：${name}（期望 ${expectedHash}，实际 ${hash}）`,
        );
      }
      return { name, source };
    });

    for (const file of verifiedFiles) {
      const target = path.join(destination, file.name);
      if (path.resolve(file.source) !== path.resolve(target)) {
        fs.copyFileSync(file.source, target);
      }
    }

    for (const notice of ['LICENSE', 'manifest.json']) {
      const sourceNotice = path.join(baseDirectory, notice);
      const targetNotice = path.join(destination, notice);
      if (
        fs.existsSync(sourceNotice) &&
        path.resolve(sourceNotice) !== path.resolve(targetNotice)
      ) {
        fs.copyFileSync(sourceNotice, targetNotice);
      }
    }

    console.log(
      `Whisper ${manifest.version}（${options.target || 'default'}）：${verifiedFiles.length} 个工具文件已校验并准备完成。`,
    );
  } finally {
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
