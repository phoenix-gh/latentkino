import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUpdaterService } from '../../src/main/updater';

interface MockCdnFixture {
  baseUrl: string;
  publicKeyPem: string;
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'];
  files: Map<string, Buffer>;
  setSignedManifest(name: string, yamlText: string, tamperSignature?: boolean): void;
  close(): Promise<void>;
}

const tempDirectories: string[] = [];
const activeServers: MockCdnFixture[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirectories.push(dir);
  return dir;
}

async function createMockCdn(options: { slowArtifact?: string } = {}): Promise<MockCdnFixture> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const files = new Map<string, Buffer>();

  const server: Server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0].replace(/^\/+/, '');
    const content = files.get(pathname);
    if (!content) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    if (options.slowArtifact && pathname === options.slowArtifact) {
      res.writeHead(200, { 'Content-Length': String(content.length) });
      const chunkSize = Math.max(1, Math.floor(content.length / 4));
      let offset = 0;
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        const slice = content.subarray(offset, offset + chunkSize);
        offset += slice.length;
        res.write(slice);
        if (offset >= content.length) {
          clearInterval(timer);
          res.end();
        }
      }, 60);
      req.on('close', () => clearInterval(timer));
      return;
    }
    res.writeHead(200, { 'Content-Length': String(content.length) });
    res.end(content);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配测试端口');

  const fixture: MockCdnFixture = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    publicKeyPem,
    privateKey,
    files,
    setSignedManifest(name, yamlText, tamperSignature = false) {
      const bytes = Buffer.from(yamlText, 'utf8');
      files.set(name, bytes);
      const signature = sign(null, bytes, privateKey);
      if (tamperSignature) signature[0] ^= 0xff;
      files.set(`${name}.sig`, Buffer.from(signature.toString('base64') + '\n', 'utf8'));
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  activeServers.push(fixture);
  return fixture;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.close();
  }
  while (tempDirectories.length > 0) {
    rmSync(tempDirectories.pop()!, { recursive: true, force: true });
  }
});

describe('updater service integration', () => {
  it('rejects missing public keys and tampered manifests before allowing download', async () => {
    const cdn = await createMockCdn();
    const userData = createTempDir('latentkino-upd-sec-');
    const installerBytes = Buffer.from('installer-data');
    const sha = createHash('sha512').update(installerBytes).digest('base64');
    cdn.files.set('LatentKino-0.2.0-win-x64.exe', installerBytes);
    cdn.setSignedManifest(
      'latest.yml',
      `version: 0.2.0\nfiles:\n  - url: LatentKino-0.2.0-win-x64.exe\n    sha512: ${sha}\n    size: ${installerBytes.length}\n`,
      true,
    );

    const noKeyService = createUpdaterService({
      currentVersion: '0.1.21',
      userDataPath: userData,
      isPackaged: false,
      platform: 'win32',
      arch: 'x64',
      getLanguage: () => 'zh',
      updateBaseUrl: cdn.baseUrl,
      publicKeys: [],
      confirmExitForUpdate: async () => true,
      prepareForInstall: async () => {},
      openDownloadedPath: async () => true,
      quitApp: () => {},
    });
    const noKeyState = await noKeyService.check(true);
    expect(noKeyState.status).toBe('error');
    expect(noKeyState.error?.code).toBe('UPDATER_KEY_UNCONFIGURED');

    const tamperedService = createUpdaterService({
      currentVersion: '0.1.21',
      userDataPath: userData,
      isPackaged: false,
      platform: 'win32',
      arch: 'x64',
      getLanguage: () => 'zh',
      updateBaseUrl: cdn.baseUrl,
      publicKeys: [cdn.publicKeyPem],
      confirmExitForUpdate: async () => true,
      prepareForInstall: async () => {},
      openDownloadedPath: async () => true,
      quitApp: () => {},
    });
    const tamperedState = await tamperedService.check(true);
    expect(tamperedState.status).toBe('error');
    expect(tamperedState.error?.code).toBe('UPDATER_SIGNATURE_INVALID');
    expect(tamperedState.availableVersion).toBeNull();
  });

  it('completes verify, localized notes, download, cancel guard, and ordered install handoff', async () => {
    const cdn = await createMockCdn();
    const userData = createTempDir('latentkino-upd-flow-');
    const installerBytes = Buffer.alloc(64 * 1024, 0x4b);
    const sha = createHash('sha512').update(installerBytes).digest('base64');
    cdn.files.set('LatentKino-0.2.0-win-x64.exe', installerBytes);
    cdn.files.set('notes/0.2.0.zh.md', Buffer.from('- 增量更新\n- 自动备份数据库', 'utf8'));
    cdn.setSignedManifest(
      'latest.yml',
      `version: 0.2.0\nfiles:\n  - url: LatentKino-0.2.0-win-x64.exe\n    sha512: ${sha}\n    size: ${installerBytes.length}\nreleaseDate: '2026-12-04T12:00:00.000Z'\n`,
    );

    const events: string[] = [];
    let allowExit = false;
    const service = createUpdaterService({
      currentVersion: '0.1.21',
      userDataPath: userData,
      isPackaged: false,
      platform: 'win32',
      arch: 'x64',
      getLanguage: () => 'zh',
      updateBaseUrl: cdn.baseUrl,
      publicKeys: [cdn.publicKeyPem],
      forceDirectDownload: true,
      confirmExitForUpdate: async () => {
        events.push(`confirm:${allowExit}`);
        return allowExit;
      },
      prepareForInstall: async (version) => {
        events.push(`prepare:${version}`);
      },
      openDownloadedPath: async () => true,
      quitApp: () => {
        events.push('quit');
      },
      onInstallHandoff: (info) => {
        events.push(`handoff:${info.version}`);
      },
    });

    // 后台检查仅发现版本并递增提示计数，不自动下载。
    const backgroundState = await service.check(false);
    expect(backgroundState.status).toBe('available');
    expect(backgroundState.availableVersion).toBe('0.2.0');
    expect(backgroundState.releaseNotes).toContain('增量更新');
    expect(backgroundState.noticeSequence).toBe(1);

    // 跳过版本会持久化。
    const skipped = await service.skipVersion('0.2.0');
    expect(skipped.skippedVersion).toBe('0.2.0');
    expect(
      JSON.parse(readFileSync(join(userData, 'updater-preferences.json'), 'utf8')).skippedVersion,
    ).toBe('0.2.0');

    // 下载并校验 SHA-512。
    const downloaded = await service.download();
    expect(downloaded.status).toBe('downloaded');
    expect(downloaded.downloadedPath).toBeTruthy();
    expect(existsSync(downloaded.downloadedPath!)).toBe(true);

    // 退出守卫拒绝时保留已下载状态和文件。
    const canceledInstall = await service.installNow();
    expect(canceledInstall.started).toBe(false);
    expect(canceledInstall.snapshot.status).toBe('downloaded');
    expect(existsSync(downloaded.downloadedPath!)).toBe(true);

    // 退出守卫同意后严格按 confirm → prepare → handoff 顺序执行。
    allowExit = true;
    const acceptedInstall = await service.installNow();
    expect(acceptedInstall.started).toBe(true);
    expect(events).toEqual(['confirm:false', 'confirm:true', 'prepare:0.2.0', 'handoff:0.2.0']);
  });

  it('rejects corrupted download payload and cleans temporary part file', async () => {
    const cdn = await createMockCdn();
    const userData = createTempDir('latentkino-upd-sha-');
    const expectedSha = createHash('sha512').update(Buffer.from('expected')).digest('base64');
    cdn.files.set('LatentKino-0.2.0-win-x64.exe', Buffer.from('corrupted-payload'));
    cdn.setSignedManifest(
      'latest.yml',
      `version: 0.2.0\nfiles:\n  - url: LatentKino-0.2.0-win-x64.exe\n    sha512: ${expectedSha}\n    size: 17\n`,
    );

    const service = createUpdaterService({
      currentVersion: '0.1.21',
      userDataPath: userData,
      isPackaged: false,
      platform: 'win32',
      arch: 'x64',
      getLanguage: () => 'zh',
      updateBaseUrl: cdn.baseUrl,
      publicKeys: [cdn.publicKeyPem],
      forceDirectDownload: true,
      confirmExitForUpdate: async () => true,
      prepareForInstall: async () => {},
      openDownloadedPath: async () => true,
      quitApp: () => {},
    });

    await service.check(true);
    const failed = await service.download();
    expect(failed.status).toBe('error');
    expect(failed.error?.code).toBe('UPDATER_CHECKSUM_MISMATCH');
    expect(existsSync(join(userData, 'updates', 'LatentKino-0.2.0-win-x64.exe'))).toBe(false);
    expect(existsSync(join(userData, 'updates', 'LatentKino-0.2.0-win-x64.exe.part'))).toBe(false);
  });

  it('supports canceling an in-flight download and returns to available state', async () => {
    const artifact = 'LatentKino-0.2.0-mac-arm64.dmg';
    const cdn = await createMockCdn({ slowArtifact: artifact });
    const userData = createTempDir('latentkino-upd-cancel-');
    const dmgBytes = Buffer.alloc(32 * 1024, 0x77);
    const sha = createHash('sha512').update(dmgBytes).digest('base64');
    cdn.files.set(artifact, dmgBytes);
    cdn.setSignedManifest(
      'latest-mac.yml',
      `version: 0.2.0\nfiles:\n  - url: ${artifact}\n    sha512: ${sha}\n    size: ${dmgBytes.length}\n`,
    );

    const openSpy = vi.fn().mockResolvedValue(true);
    const quitSpy = vi.fn();
    const service = createUpdaterService({
      currentVersion: '0.1.21',
      userDataPath: userData,
      isPackaged: false,
      platform: 'darwin',
      arch: 'arm64',
      isMacAppSigned: () => false,
      getLanguage: () => 'zh',
      updateBaseUrl: cdn.baseUrl,
      publicKeys: [cdn.publicKeyPem],
      forceDirectDownload: true,
      confirmExitForUpdate: async () => true,
      prepareForInstall: async () => {},
      openDownloadedPath: openSpy,
      quitApp: quitSpy,
    });

    const checked = await service.check(true);
    expect(checked.mode).toBe('mac-dmg');
    expect(checked.status).toBe('available');

    const downloading = service.download();
    await new Promise((resolve) => setTimeout(resolve, 40));
    await service.cancelDownload();
    const afterCancel = await downloading;
    expect(afterCancel.status).toBe('available');
    expect(existsSync(join(userData, 'updates', `${artifact}.part`))).toBe(false);

    // 重新下载并验证 macOS 自签模式挂载 DMG 后正常退出。
    const completed = await service.download();
    expect(completed.status).toBe('downloaded');
    const installed = await service.installNow();
    expect(installed.started).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(completed.downloadedPath, 'open');
    expect(quitSpy).toHaveBeenCalledOnce();
  });
});
