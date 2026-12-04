import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchDesktop } from './helpers/desktop';
import { selectOption } from './helpers/select';
import { withContinuousFixture } from '../helpers/continuous-fixture';

async function startMockUpdateServer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const installerName = 'LatentKino-9.9.0-win-x64.exe';
  const installerPayload = Buffer.alloc(48 * 1024, 0x5a);
  const sha512 = createHash('sha512').update(installerPayload).digest('base64');
  const manifestText = [
    'version: 9.9.0',
    'files:',
    `  - url: ${installerName}`,
    `    sha512: ${sha512}`,
    `    size: ${installerPayload.length}`,
    `path: ${installerName}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-04T12:00:00.000Z'",
    '',
  ].join('\n');
  const manifestBytes = Buffer.from(manifestText, 'utf8');
  const signature = sign(null, manifestBytes, privateKey).toString('base64') + '\n';
  const notesZh = Buffer.from(
    '### 更新亮点\n- 支持客户端自主增量更新\n- 更新前自动备份本地数据库\n',
    'utf8',
  );

  const files = new Map<string, Buffer>([
    ['latest.yml', manifestBytes],
    ['latest.yml.sig', Buffer.from(signature, 'utf8')],
    [installerName, installerPayload],
    ['notes/9.9.0.zh.md', notesZh],
  ]);

  const server: Server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0].replace(/^\/+/, '');
    const content = files.get(pathname);
    if (!content) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Length': String(content.length) });
    res.end(content);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('无法分配测试端口');

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    publicKeyPem,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('client updater verifies signed manifest, respects unsaved guard, backs up sqlite and hands off install', async () =>
  withContinuousFixture(async (fixture) => {
    test.setTimeout(60000);
    // 准备两个可选工作流用于制造真实的未保存修改。
    for (const id of ['wf-update-a', 'wf-update-b']) {
      fixture.db.put('workflow', id, {
        name: id,
        enabled: true,
        outputType: 'video',
        modes: ['T2VA'],
        minSeconds: 1,
        maxSeconds: 10,
        durationOptions: [],
        maxReferences: 0,
        mappings: [],
        outputNodes: [],
      });
    }

    const mockServer = await startMockUpdateServer();
    const application = await launchDesktop(fixture.root, undefined, {
      LATENTKINO_UPDATE_URL: mockServer.baseUrl,
      LATENTKINO_UPDATE_PUBLIC_KEY: mockServer.publicKeyPem,
      LATENTKINO_TEST_CURRENT_VERSION: '0.1.21',
      LATENTKINO_UPDATE_MODE: 'nsis-auto',
      LATENTKINO_UPDATE_CHECK_DELAY_MS: '150',
    });

    let exitedNormally = false;
    try {
      const page = await application.firstWindow();
      // 启动延迟检查发现新版本后，侧栏设置出现红点且不改变“设置”按钮名称，同时弹出轻提示。
      const settingsButton = page.getByRole('button', { name: '设置', exact: true });
      await expect(settingsButton.locator('.sidebar-update-dot')).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('发现新版本 v9.9.0')).toBeVisible({ timeout: 10000 });

      // 进入“设置 → 关于与更新”，查看版本与中文更新日志并下载安装包。
      await settingsButton.click();
      await page
        .getByRole('tablist', { name: '设置分类' })
        .getByRole('tab', { name: '关于与更新', exact: true })
        .click();

      const versionRegion = page.getByRole('region', { name: '版本信息' });
      await expect(versionRegion).toContainText('v0.1.21');
      const statusRegion = page.getByRole('region', { name: '更新状态' });
      await expect(statusRegion).toContainText('最新版本 v9.9.0');
      await expect(statusRegion).toContainText('支持客户端自主增量更新');

      await statusRegion.getByRole('button', { name: '立即下载', exact: true }).click();
      await expect(
        statusRegion.getByRole('button', { name: '立即重启并安装', exact: true }),
      ).toBeVisible({ timeout: 15000 });

      // 先制造一处未保存修改，验证“立即重启并安装”触发离开守卫，取消后保留应用和已下载包。
      await page
        .getByRole('tablist', { name: '设置分类' })
        .getByRole('tab', { name: '视频生成', exact: true })
        .click();
      const defaults = page.getByRole('region', { name: '全局视频默认设置', exact: true });
      await selectOption(
        defaults.getByLabel('默认视频生成方案', { exact: true }),
        'workflow:wf-update-a',
      );

      // 直接通过已暴露的 updater 接口或弹窗发起安装，触发未保存守卫并点击“继续编辑”取消。
      const installCanceledPromise = page.evaluate(() => window.studio.updater.installNow());
      const alertDialog = page.getByRole('alertdialog');
      await expect(alertDialog).toContainText('当前内容尚未保存');
      await alertDialog.getByRole('button', { name: '继续编辑', exact: true }).click();
      const canceledResult = await installCanceledPromise;
      expect(canceledResult.started).toBe(false);
      expect(canceledResult.snapshot.status).toBe('downloaded');

      // 保存修改后回到“关于与更新”，再次点击“立即重启并安装”，验证优雅停机、数据库备份与安装交接。
      await defaults.getByRole('button', { name: '保存设置', exact: true }).click();
      await expect(page.getByText('全局默认已保存。', { exact: true })).toBeVisible();
      await page
        .getByRole('tablist', { name: '设置分类' })
        .getByRole('tab', { name: '关于与更新', exact: true })
        .click();

      const closePromise = new Promise<void>((resolve) =>
        application.once('close', () => resolve()),
      );
      await page
        .getByRole('region', { name: '更新状态' })
        .getByRole('button', { name: '立即重启并安装', exact: true })
        .click();
      await closePromise;
      exitedNormally = true;

      const backupsDir = join(fixture.root, 'backups');
      expect(existsSync(backupsDir)).toBe(true);
      const backups = readdirSync(backupsDir).filter((name) =>
        name.startsWith('studio-pre-v9.9.0-'),
      );
      expect(backups.length).toBeGreaterThanOrEqual(1);

      const handoffPath = join(fixture.root, 'updater-handoff.json');
      expect(existsSync(handoffPath)).toBe(true);
      const handoff = JSON.parse(readFileSync(handoffPath, 'utf8'));
      expect(handoff.version).toBe('9.9.0');
      expect(handoff.mode).toBe('nsis-auto');
      expect(existsSync(handoff.downloadedPath)).toBe(true);
    } finally {
      if (!exitedNormally) {
        await application.close();
      }
      await mockServer.close();
    }
  }));
