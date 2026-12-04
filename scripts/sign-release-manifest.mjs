/**
 * LatentKino 更新清单 Ed25519 离线签名与密钥生成工具。
 *
 * 用法：
 * 1. 生成离线密钥对（私钥默认写入 .cache/release-signing-key.pem，公钥打印或写入配置）：
 *    node scripts/sign-release-manifest.mjs --keygen [--out-private <私钥路径>] [--write-public-key]
 *
 * 2. 为 electron-builder 产出的 latest.yml / latest-mac.yml 生成 .sig 签名文件：
 *    node scripts/sign-release-manifest.mjs out/latest.yml out/latest-mac.yml --key <私钥路径>
 *    （也可通过环境变量 LATENTKINO_RELEASE_PRIVATE_KEY 传入 PEM 私钥）
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const publicKeysModulePath = resolve(projectRoot, 'src/main/updater-public-keys.ts');

function parseArgs(argv) {
  const result = {
    keygen: false,
    writePublicKey: false,
    privateKeyPath: '',
    manifests: [],
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--keygen') {
      result.keygen = true;
    } else if (arg === '--write-public-key') {
      result.writePublicKey = true;
    } else if ((arg === '--key' || arg === '--out-private') && argv[index + 1]) {
      result.privateKeyPath = resolve(argv[++index]);
    } else if (!arg.startsWith('-')) {
      result.manifests.push(resolve(arg));
    }
  }
  return result;
}

function loadPrivateKey(privateKeyPath) {
  const fromEnv = process.env.LATENTKINO_RELEASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  const pem = fromEnv
    ? fromEnv
    : privateKeyPath && existsSync(privateKeyPath)
      ? readFileSync(privateKeyPath, 'utf8')
      : '';
  if (!pem) {
    throw new Error(
      '未提供 Ed25519 私钥。请传入 --key <私钥路径> 或设置环境变量 LATENTKINO_RELEASE_PRIVATE_KEY。',
    );
  }
  const keyObject = createPrivateKey(pem);
  if (keyObject.asymmetricKeyType !== 'ed25519') {
    throw new Error('提供的私钥不是 Ed25519 密钥。');
  }
  return keyObject;
}

function runKeygen(options) {
  const outputPath =
    options.privateKeyPath || resolve(projectRoot, '.cache/release-signing-key.pem');
  if (existsSync(outputPath)) {
    throw new Error(`私钥文件已存在，已拒绝覆盖：${outputPath}`);
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const publicPem = publicKey.export({ format: 'pem', type: 'spki' }).toString().trim();

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, privatePem, { mode: 0o600 });
  console.log(`已生成离线 Ed25519 私钥（请妥善离线备份，切勿提交到仓库）：\n${outputPath}\n`);
  console.log(`对应的客户端验签公钥：\n${publicPem}\n`);

  if (options.writePublicKey) {
    const content = [
      '/**',
      ' * 客户端内置的 Ed25519 更新清单验签公钥列表（PEM 格式）。',
      ' * 支持同时配置多把公钥以平滑完成密钥轮换；运行 `npm run sign:release -- --keygen` 生成离线私钥后，',
      ' * 将对应公钥填入此数组并随新版客户端发布。',
      ' */',
      `export const EMBEDDED_UPDATER_PUBLIC_KEYS: readonly string[] = [${JSON.stringify(publicPem)}];`,
      '',
    ].join('\n');
    writeFileSync(publicKeysModulePath, content, 'utf8');
    console.log(`已写入公钥配置：${publicKeysModulePath}`);
  }
}

function signManifests(options) {
  if (options.manifests.length === 0) {
    throw new Error('请至少提供一个待签名的清单文件路径（例如 out/latest.yml）。');
  }
  const privateKey = loadPrivateKey(options.privateKeyPath);
  const publicKey = createPublicKey(privateKey);

  for (const manifestPath of options.manifests) {
    const manifestBytes = readFileSync(manifestPath);
    const signature = sign(null, manifestBytes, privateKey);
    if (!verify(null, manifestBytes, publicKey, signature)) {
      throw new Error(`签名自检失败：${manifestPath}`);
    }
    const signaturePath = `${manifestPath}.sig`;
    writeFileSync(signaturePath, signature.toString('base64') + '\n', 'utf8');
    console.log(`已签名：${signaturePath}`);
  }
}

const options = parseArgs(process.argv.slice(2));
if (options.keygen) {
  runKeygen(options);
} else {
  signManifests(options);
}
