import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createDevelopmentRuntime } from '../../scripts/development/runtime.mjs';

async function unusedPort() {
  const socket = createServer();
  await new Promise<void>((resolveListening, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolveListening);
  });
  const address = socket.address();
  if (!address || typeof address === 'string') throw new Error('没有取得测试端口。');
  const port = address.port;
  await new Promise<void>((resolveClosed, reject) => {
    socket.close((error) => (error ? reject(error) : resolveClosed()));
  });
  return port;
}

it('builds and watches all development targets before exposing their completed updates', async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'mk-development-live-'));
  const port = await unusedPort();
  const completed: string[] = [];
  const runtime = createDevelopmentRuntime({
    projectRoot,
    port,
    forceDependencies: true,
    onBuildComplete: (target) => completed.push(target),
  });
  try {
    await mkdir(join(projectRoot, 'src', 'renderer'), { recursive: true });
    for (const target of ['main', 'preload', 'runner']) {
      await writeFile(join(projectRoot, 'src', `${target}.ts`), 'export const revision = 1;\n');
      await writeFile(
        join(projectRoot, `vite.${target}.config.mts`),
        "export default { logLevel: 'silent' };\n",
      );
    }
    await writeFile(
      join(projectRoot, 'src', 'main.ts'),
      "import { readFileSync } from 'node:fs';\nimport { app } from 'electron';\nexport const revision = readFileSync.name + typeof app;\n",
    );
    await writeFile(
      join(projectRoot, 'vite.renderer.config.ts'),
      "export default { logLevel: 'silent' };\n",
    );
    await writeFile(
      join(projectRoot, 'src', 'renderer', 'index.html'),
      '<!doctype html><title>isolated development fixture</title>',
    );
    await runtime.initialize();
    expect(completed).toEqual(['main', 'preload', 'runner']);
    const mainBundle = await readFile(join(projectRoot, '.vite', 'build', 'main.cjs'), 'utf8');
    expect(mainBundle).toMatch(/require\(["']electron["']\)/);
    expect(mainBundle).toMatch(/require\(["']node:fs["']\)/);
    const response = await fetch(runtime.rendererUrl);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('isolated development fixture');
    await writeFile(join(projectRoot, 'src', 'runner.ts'), 'export const revision = 2;\n');
    await vi.waitFor(() =>
      expect(completed.filter((target) => target === 'runner')).toHaveLength(2),
    );
  } finally {
    await runtime.close();
    if (!resolve(projectRoot).startsWith(resolve(tmpdir()) + sep + 'mk-development-live-'))
      throw new Error('测试目录超出临时目录范围。');
    await rm(projectRoot, { recursive: true, force: true });
  }
});
