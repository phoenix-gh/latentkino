import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareSemver,
  formatByteSize,
  isNewerVersion,
  parseReleaseManifestYaml,
  resolveSafeUpdateUrl,
  selectManifestArtifact,
} from '../../src/shared/updater';
import {
  parsePublicKeyList,
  verifyFileSha512,
  verifyManifestSignature,
} from '../../src/main/updater-verify';
import { backupDatabaseBeforeUpdate } from '../../src/main/database-backup';
import { parseDeepLinkUrl } from '../../src/shared/deep-link';

const tempDirectories: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirectories.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirectories.length > 0) {
    const dir = tempDirectories.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('semver comparison', () => {
  it('compares major, minor, patch, and prerelease versions', () => {
    expect(compareSemver('0.2.0', '0.1.21')).toBe(1);
    expect(compareSemver('0.1.21', '0.1.21')).toBe(0);
    expect(compareSemver('0.1.20', '0.1.21')).toBe(-1);
    expect(compareSemver('0.2.0', '0.2.0-beta.1')).toBe(1);
    expect(compareSemver('0.2.0-beta.2', '0.2.0-beta.10')).toBe(-1);
    expect(isNewerVersion('1.0.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('0.1.21', '0.1.21')).toBe(false);
    expect(isNewerVersion('invalid', '0.1.21')).toBe(false);
  });
});

describe('manifest parsing and artifact selection', () => {
  it('parses Windows latest.yml with multiline release notes', () => {
    const manifest = parseReleaseManifestYaml(`
version: 0.2.0
files:
  - url: LatentKino-0.2.0-win-x64.exe
    sha512: abc123==
    size: 214000000
    blockMapSize: 224000
path: LatentKino-0.2.0-win-x64.exe
sha512: abc123==
releaseDate: '2026-12-04T12:00:00.000Z'
releaseNotes: |
  - 新增客户端增量更新
  - 优化导出稳定性
`);
    expect(manifest.version).toBe('0.2.0');
    expect(manifest.releaseDate).toBe('2026-12-04T12:00:00.000Z');
    expect(manifest.releaseNotes).toBe('- 新增客户端增量更新\n- 优化导出稳定性');
    expect(
      selectManifestArtifact(manifest, { platform: 'win32', arch: 'x64', mode: 'nsis-auto' }),
    ).toEqual({
      url: 'LatentKino-0.2.0-win-x64.exe',
      sha512: 'abc123==',
      size: 214000000,
      blockMapSize: 224000,
    });
  });

  it('selects matching macOS architecture DMG for self-signed mode and ZIP for signed mode', () => {
    const manifest = parseReleaseManifestYaml(`
version: 0.2.0
files:
  - url: LatentKino-0.2.0-mac-arm64.zip
    sha512: zipArm==
    size: 100
  - url: LatentKino-0.2.0-mac-arm64.dmg
    sha512: dmgArm==
    size: 110
  - url: LatentKino-0.2.0-mac-x64.zip
    sha512: zipX64==
    size: 120
  - url: LatentKino-0.2.0-mac-x64.dmg
    sha512: dmgX64==
    size: 130
releaseDate: '2026-12-04T12:00:00.000Z'
`);
    expect(
      selectManifestArtifact(manifest, { platform: 'darwin', arch: 'arm64', mode: 'mac-dmg' }),
    )?.toMatchObject({ url: 'LatentKino-0.2.0-mac-arm64.dmg', sha512: 'dmgArm==' });
    expect(
      selectManifestArtifact(manifest, { platform: 'darwin', arch: 'x64', mode: 'mac-dmg' }),
    )?.toMatchObject({ url: 'LatentKino-0.2.0-mac-x64.dmg', sha512: 'dmgX64==' });
    expect(
      selectManifestArtifact(manifest, { platform: 'darwin', arch: 'arm64', mode: 'mac-auto' }),
    )?.toMatchObject({ url: 'LatentKino-0.2.0-mac-arm64.zip', sha512: 'zipArm==' });
  });

  it('rejects path traversal and cross-origin URLs in manifest artifacts', () => {
    expect(
      resolveSafeUpdateUrl('https://dl.latentkino.com/releases/stable', 'LatentKino-0.2.0.exe'),
    ).toBe('https://dl.latentkino.com/releases/stable/LatentKino-0.2.0.exe');
    expect(
      resolveSafeUpdateUrl('https://dl.latentkino.com/releases/stable/', 'notes/0.2.0.zh.md'),
    ).toBe('https://dl.latentkino.com/releases/stable/notes/0.2.0.zh.md');
    expect(() =>
      resolveSafeUpdateUrl('https://dl.latentkino.com/releases/stable', '../evil.exe'),
    ).toThrow();
    expect(() =>
      resolveSafeUpdateUrl('https://dl.latentkino.com/releases/stable', 'https://evil.test/a.exe'),
    ).toThrow();
    expect(() =>
      resolveSafeUpdateUrl('https://dl.latentkino.com/releases/stable', 'a\\b.exe'),
    ).toThrow();
  });

  it('formats byte sizes cleanly', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(12.4 * 1024 * 1024)).toBe('12.4 MB');
  });
});

describe('Ed25519 signature and SHA-512 verification', () => {
  it('verifies valid signatures, rejects tampering, and supports key rotation', () => {
    const primary = generateKeyPairSync('ed25519');
    const secondary = generateKeyPairSync('ed25519');
    const primaryPem = primary.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const secondaryPem = secondary.publicKey.export({ format: 'pem', type: 'spki' }).toString();

    const manifestBytes = Buffer.from('version: 0.2.0\npath: LatentKino-0.2.0-win-x64.exe\n');
    const primarySignature = sign(null, manifestBytes, primary.privateKey).toString('base64');
    const secondarySignature = sign(null, manifestBytes, secondary.privateKey).toString('base64');

    expect(verifyManifestSignature(manifestBytes, primarySignature, [])).toBe(false);
    expect(verifyManifestSignature(manifestBytes, primarySignature, [primaryPem])).toBe(true);
    expect(
      verifyManifestSignature(
        Buffer.from('version: 0.2.1\npath: LatentKino-0.2.0-win-x64.exe\n'),
        primarySignature,
        [primaryPem],
      ),
    ).toBe(false);
    expect(verifyManifestSignature(manifestBytes, 'not-base64', [primaryPem])).toBe(false);

    const rotatedKeys = parsePublicKeyList(`${primaryPem}\n${secondaryPem}`);
    expect(rotatedKeys).toHaveLength(2);
    expect(verifyManifestSignature(manifestBytes, primarySignature, rotatedKeys)).toBe(true);
    expect(verifyManifestSignature(manifestBytes, secondarySignature, rotatedKeys)).toBe(true);
  });

  it('verifies streaming SHA-512 file integrity', async () => {
    const dir = createTempDir('latentkino-sha-');
    const filePath = join(dir, 'installer.bin');
    const payload = Buffer.from('LatentKino installer payload');
    writeFileSync(filePath, payload);
    const expected = createHash('sha512').update(payload).digest('base64');
    const wrong = createHash('sha512').update(Buffer.from('other')).digest('base64');

    await expect(verifyFileSha512(filePath, expected)).resolves.toBe(true);
    await expect(verifyFileSha512(filePath, wrong)).resolves.toBe(false);
  });
});

describe('database backup before update', () => {
  it('copies studio.sqlite atomically and retains only the newest backups', async () => {
    const dir = createTempDir('latentkino-backup-');
    const dbPath = join(dir, 'studio.sqlite');
    const backupsDir = join(dir, 'backups');
    writeFileSync(dbPath, 'sqlite-binary-content');

    const created: string[] = [];
    for (let index = 0; index < 7; index++) {
      const result = await backupDatabaseBeforeUpdate({
        dbPath,
        backupsDir,
        targetVersion: `0.2.${index}`,
        maxBackups: 5,
        now: new Date(Date.UTC(2026, 11, 4, 10, 0, index)),
      });
      expect(result).not.toBeNull();
      created.push(result!.backupPath);
      const stamp = new Date(Date.UTC(2026, 11, 4, 10, 0, index));
      utimesSync(result!.backupPath, stamp, stamp);
    }

    expect(existsSync(created[0])).toBe(false);
    expect(existsSync(created[1])).toBe(false);
    for (let index = 2; index < 7; index++) {
      expect(existsSync(created[index])).toBe(true);
      expect(readFileSync(created[index], 'utf8')).toBe('sqlite-binary-content');
    }
  });
});

describe('deep-link protocol compatibility', () => {
  it('accepts both mkstudio:// and latentkino:// workflow import links', () => {
    expect(parseDeepLinkUrl('latentkino://import-workflow?slug=cinema-pack')).toEqual({
      kind: 'import-workflow',
      slug: 'cinema-pack',
    });
    expect(parseDeepLinkUrl('mkstudio://import-workflow?slug=cinema-pack')).toEqual({
      kind: 'import-workflow',
      slug: 'cinema-pack',
    });
  });
});
