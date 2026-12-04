/**
 * 更新清单 Ed25519 验签与安装包 SHA-512 完整性校验。
 * 无商业代码签名证书时，通过内置公钥 + 清单内 SHA-512 形成完整防篡改信任链。
 */
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

/** 解析环境变量或内置配置中的一把或多把 PEM / Base64 SPKI 公钥。 */
export function parsePublicKeyList(raw: string | readonly string[] | undefined): string[] {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const keys: string[] = [];
  for (const item of items) {
    const normalized = item.replace(/\\n/g, '\n').trim();
    if (!normalized) continue;
    if (normalized.includes('BEGIN PUBLIC KEY')) {
      const pemMatches = normalized.match(
        /-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g,
      );
      if (pemMatches) {
        for (const pem of pemMatches) keys.push(pem.trim());
      }
      continue;
    }
    for (const part of normalized.split(/[,\r\n]+/)) {
      const trimmed = part.trim();
      if (trimmed) keys.push(trimmed);
    }
  }
  return keys;
}

function toEd25519PublicKey(keyMaterial: string) {
  if (keyMaterial.includes('BEGIN PUBLIC KEY')) {
    return createPublicKey(keyMaterial);
  }
  const der = Buffer.from(keyMaterial, 'base64');
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

/**
 * 使用内置公钥列表验证更新清单原文的 Ed25519 签名（Base64 编码）。
 * 只要命中任意一把有效公钥即放行，便于后续密钥轮换；空公钥列表始终返回 false。
 */
export function verifyManifestSignature(
  manifestBytes: Buffer,
  signatureBase64: string,
  publicKeys: readonly string[],
): boolean {
  const cleanedSignature = signatureBase64.trim();
  if (!cleanedSignature || publicKeys.length === 0) return false;

  let signature: Buffer;
  try {
    signature = Buffer.from(cleanedSignature, 'base64');
  } catch {
    return false;
  }
  // Ed25519 签名长度固定为 64 字节。
  if (signature.length !== 64) return false;

  for (const keyMaterial of publicKeys) {
    try {
      const keyObject = toEd25519PublicKey(keyMaterial);
      if (keyObject.asymmetricKeyType !== 'ed25519') continue;
      if (verify(null, manifestBytes, keyObject, signature)) {
        return true;
      }
    } catch {
      continue;
    }
  }
  return false;
}

/** 流式计算本地文件的 Base64 编码 SHA-512，与 electron-builder 清单格式保持一致。 */
export function hashFileSha512Base64(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

export function compareSha512Base64(actualBase64: string, expectedBase64: string): boolean {
  const actual = Buffer.from(actualBase64.trim(), 'base64');
  const expected = Buffer.from(expectedBase64.trim(), 'base64');
  if (actual.length !== 64 || expected.length !== 64) return false;
  return timingSafeEqual(actual, expected);
}

export async function verifyFileSha512(
  filePath: string,
  expectedSha512Base64: string,
): Promise<boolean> {
  const actual = await hashFileSha512Base64(filePath);
  return compareSha512Base64(actual, expectedSha512Base64);
}
