import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';

const execute = promisify(execFile);
const powershell = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

async function launcherFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'mk-development-launcher-'));
  const projectRoot = join(directory, 'project');
  const scriptsDirectory = join(projectRoot, 'scripts');
  const launcherPath = join(scriptsDirectory, 'start-dev-desktop.ps1');
  const source = await readFile(resolve('scripts/start-dev-desktop.ps1'));
  // Windows PowerShell 5 需要 BOM 才能稳定识别脚本中的中文注释。
  expect([...source.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  await mkdir(scriptsDirectory, { recursive: true });
  await writeFile(launcherPath, source);
  await writeFile(
    join(directory, 'npm.cmd'),
    [
      '@echo off',
      `if "%1"=="start" if defined MK_STUDIO_LAUNCHER_TEST_WAIT_SCRIPT "${process.execPath}" "%MK_STUDIO_LAUNCHER_TEST_WAIT_SCRIPT%"`,
      'echo %* > "%MK_STUDIO_LAUNCHER_TEST_LOG%"',
      'exit /b 0',
      '',
    ].join('\r\n'),
  );
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path'),
  );
  const inheritedPath = process.env.Path ?? process.env.PATH ?? '';

  function run(action: string, extraEnvironment: NodeJS.ProcessEnv = {}) {
    return execute(
      powershell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        launcherPath,
        '-Action',
        action,
      ],
      {
        windowsHide: true,
        env: {
          ...environment,
          Path: `${directory};${inheritedPath}`,
          MK_STUDIO_LAUNCHER_TEST_LOG: join(directory, `${action}-arguments.txt`),
          ...extraEnvironment,
        },
      },
    );
  }

  async function cleanup() {
    if (dirname(resolve(directory)) !== resolve(tmpdir()))
      throw new Error('启动器测试目录超出临时目录范围。');
    await rm(directory, { recursive: true, force: true });
  }

  return { directory, projectRoot, run, cleanup };
}

describe.skipIf(process.platform !== 'win32')('Windows development launcher', () => {
  for (const [action, expectedArguments] of [
    ['Start', 'start'],
    ['Restart', 'run dev:restart'],
    ['Status', 'run dev:status'],
    ['Stop', 'run dev:stop'],
  ]) {
    it(`parses in Windows PowerShell and forwards ${action} to npm`, async () => {
      const fixture = await launcherFixture();
      try {
        // 使用假的 npm，仅验证真实 Windows PowerShell 的编码、解析和参数，不启动用户应用。
        await fixture.run(action);
        expect(
          (await readFile(join(fixture.directory, `${action}-arguments.txt`), 'utf8')).trim(),
        ).toBe(expectedArguments);
      } finally {
        await fixture.cleanup();
      }
    });
  }

  it('allows status to run while a long start keeps its own log open', async () => {
    const fixture = await launcherFixture();
    const readyPath = join(fixture.directory, 'start-ready.txt');
    const releasePath = join(fixture.directory, 'release-start.txt');
    const waitScript = join(fixture.directory, 'wait-start.cjs');
    await writeFile(
      waitScript,
      [
        "const fs = require('node:fs');",
        "fs.writeFileSync(process.env.MK_STUDIO_LAUNCHER_TEST_READY, 'ready');",
        'const deadline = setTimeout(() => process.exit(1), 8000);',
        'const timer = setInterval(() => {',
        '  if (!fs.existsSync(process.env.MK_STUDIO_LAUNCHER_TEST_RELEASE)) return;',
        '  clearInterval(timer);',
        '  clearTimeout(deadline);',
        '}, 20);',
      ].join('\n'),
    );
    const start = fixture.run('Start', {
      MK_STUDIO_LAUNCHER_TEST_WAIT_SCRIPT: waitScript,
      MK_STUDIO_LAUNCHER_TEST_READY: readyPath,
      MK_STUDIO_LAUNCHER_TEST_RELEASE: releasePath,
    });
    void start.catch(() => {});
    try {
      await vi.waitFor(async () => expect(await readFile(readyPath, 'utf8')).toBe('ready'), {
        timeout: 5000,
      });
      await fixture.run('Status');
      expect((await readFile(join(fixture.directory, 'Status-arguments.txt'), 'utf8')).trim()).toBe(
        'run dev:status',
      );
      const logNames = await readdir(join(fixture.projectRoot, '.cache'));
      expect(logNames.filter((name) => /^dev-desktop-start-\d+\.log$/.test(name))).toHaveLength(1);
      expect(logNames.filter((name) => /^dev-desktop-status-\d+\.log$/.test(name))).toHaveLength(1);
    } finally {
      await writeFile(releasePath, 'release');
      await start.catch(() => {});
      await fixture.cleanup();
    }
  });
});
