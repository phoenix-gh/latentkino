import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimDevelopmentSession,
  createDevelopmentControlServer,
  readDevelopmentSession,
  requestDevelopmentControl,
  type DevelopmentSessionClaim,
  type DevelopmentSessionRecord,
} from '../../scripts/development/session.mjs';

describe('development session ownership', () => {
  let directory: string;
  const claims: DevelopmentSessionClaim[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mk-development-session-'));
  });

  afterEach(async () => {
    await Promise.all(claims.splice(0).map((claim) => claim.release()));
    await rm(directory, { recursive: true, force: true });
  });

  async function claimSession(pid = 1001) {
    const claim = await claimDevelopmentSession({
      directory,
      projectRoot: join(directory, 'project'),
      pid,
      isProcessAlive: () => true,
    });
    claims.push(claim);
    return claim;
  }

  it('keeps an active session and its files unchanged on a second launch', async () => {
    const first = await claimSession();
    await first.write({ token: 'private-token', controlUrl: 'http://127.0.0.1:12345' });
    const initialRecord = await readFile(join(directory, 'session.json'), 'utf8');
    const initialLock = await readFile(join(directory, 'session.lock'), 'utf8');

    await expect(claimSession(1002)).rejects.toMatchObject({
      code: 'DEVELOPMENT_ALREADY_RUNNING',
    });
    expect(await readFile(join(directory, 'session.json'), 'utf8')).toBe(initialRecord);
    expect(await readFile(join(directory, 'session.lock'), 'utf8')).toBe(initialLock);
  });

  it('allows only one simultaneous claimant', async () => {
    const attempts = await Promise.allSettled([claimSession(1001), claimSession(1002)]);
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    const rejection = attempts.find((attempt) => attempt.status === 'rejected');
    expect(rejection).toMatchObject({
      reason: { code: 'DEVELOPMENT_ALREADY_RUNNING' },
    });
  });

  it('recovers a dead owner without touching unrelated files', async () => {
    const projectRoot = join(directory, 'project');
    await mkdir(projectRoot);
    await writeFile(join(projectRoot, 'main.cjs'), 'existing build');
    await writeFile(
      join(directory, 'session.lock'),
      JSON.stringify({ pid: 999, projectRoot, sessionId: 'old-owner' }),
    );
    await writeFile(
      join(directory, 'session.json'),
      JSON.stringify({
        pid: 999,
        projectRoot,
        sessionId: 'old-owner',
        token: 'old-token',
        controlUrl: 'http://127.0.0.1:12345',
      }),
    );
    const claim = await claimDevelopmentSession({
      directory,
      projectRoot,
      pid: 1001,
      isProcessAlive: (pid) => pid !== 999,
    });
    claims.push(claim);
    await claim.write({ token: 'new-token', controlUrl: 'http://127.0.0.1:23456' });

    expect(await readDevelopmentSession(directory)).toMatchObject({
      pid: 1001,
      token: 'new-token',
      sessionId: claim.sessionId,
    });
    expect(await readFile(join(projectRoot, 'main.cjs'), 'utf8')).toBe('existing build');
  });

  it('does not erase another owner when an old claimant releases', async () => {
    const first = await claimSession();
    await first.write({ token: 'first', controlUrl: 'http://127.0.0.1:12345' });
    const replacement = {
      sessionId: 'replacement-owner',
      pid: 1002,
      projectRoot: join(directory, 'project'),
      token: 'replacement',
      controlUrl: 'http://127.0.0.1:23456',
    };
    await writeFile(join(directory, 'session.lock'), JSON.stringify(replacement));
    await writeFile(join(directory, 'session.json'), JSON.stringify(replacement));

    await expect(first.write({ token: 'obsolete' })).rejects.toThrow('会话');
    await first.release();
    expect(await readDevelopmentSession(directory)).toEqual(replacement);
    expect(JSON.parse(await readFile(join(directory, 'session.lock'), 'utf8'))).toEqual(
      replacement,
    );
  });

  it('protects session identity and removes only its own records', async () => {
    const claim = await claimSession();
    await claim.write({
      token: 'private',
      controlUrl: 'http://127.0.0.1:12345',
      pid: 0,
      projectRoot: 'another-project',
      sessionId: 'forged-owner',
    });
    expect(await readDevelopmentSession(directory)).toMatchObject({
      pid: 1001,
      projectRoot: join(directory, 'project'),
      sessionId: claim.sessionId,
    });
    await claim.release();
    expect(await readDevelopmentSession(directory)).toBeNull();
    await expect(readFile(join(directory, 'session.lock'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('refuses to take ownership when an active record is missing its lock', async () => {
    await writeFile(
      join(directory, 'session.json'),
      JSON.stringify({
        sessionId: 'active-without-lock',
        pid: 1001,
        projectRoot: join(directory, 'project'),
        token: 'private',
        controlUrl: 'http://127.0.0.1:12345',
      }),
    );
    await expect(claimSession(1002)).rejects.toMatchObject({
      code: 'DEVELOPMENT_ALREADY_RUNNING',
    });
  });

  it('does not publish incomplete control credentials', async () => {
    const claim = await claimSession();
    await expect(claim.write({ token: '', controlUrl: '' })).rejects.toThrow('控制');
    expect(await readDevelopmentSession(directory)).toBeNull();
  });
});

describe('development control server', () => {
  const servers: Awaited<ReturnType<typeof createDevelopmentControlServer>>[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  });

  async function createServer(
    overrides: Partial<Parameters<typeof createDevelopmentControlServer>[0]> = {},
  ) {
    const server = await createDevelopmentControlServer({
      token: 'private-token',
      getStatus: () => ({ phase: 'running', electronPid: 2001 }),
      onRestart: async () => {},
      onStop: async () => {},
      ...overrides,
    });
    servers.push(server);
    return server;
  }

  function record(controlUrl: string): DevelopmentSessionRecord {
    return {
      sessionId: 'owner',
      pid: 1001,
      projectRoot: 'project',
      token: 'private-token',
      controlUrl,
    };
  }

  it('requires the token for both reads and mutations', async () => {
    const onRestart = vi.fn();
    const server = await createServer({ onRestart });
    expect((await fetch(`${server.url}/status`)).status).toBe(401);
    expect(
      (
        await fetch(`${server.url}/restart`, {
          method: 'POST',
          headers: { Authorization: 'Bearer wrong-token' },
        })
      ).status,
    ).toBe(401);
    expect(onRestart).not.toHaveBeenCalled();
    expect(await requestDevelopmentControl(record(server.url), 'status')).toEqual({
      phase: 'running',
      electronPid: 2001,
    });
  });

  it('acknowledges restart while the application is still awaiting confirmation', async () => {
    let completeRestart: (() => void) | undefined;
    const pendingConfirmation = new Promise<void>((resolve) => {
      completeRestart = resolve;
    });
    const onRestart = vi.fn(() => pendingConfirmation);
    const server = await createServer({ onRestart });
    try {
      expect(await requestDevelopmentControl(record(server.url), 'restart')).toMatchObject({
        accepted: true,
      });
      await vi.waitFor(() => expect(onRestart).toHaveBeenCalledOnce());
    } finally {
      completeRestart?.();
    }
  });

  it('reports command failures without leaving an unhandled rejection', async () => {
    const failure = new Error('application disconnected');
    const onError = vi.fn();
    const server = await createServer({
      onStop: async () => {
        throw failure;
      },
      onError,
    });
    await requestDevelopmentControl(record(server.url), 'stop');
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
    expect(await requestDevelopmentControl(record(server.url), 'status')).toMatchObject({
      phase: 'running',
    });
  });

  it('rejects unsupported routes and method changes', async () => {
    const onRestart = vi.fn();
    const server = await createServer({ onRestart });
    const headers = { Authorization: 'Bearer private-token' };
    expect((await fetch(`${server.url}/restart`, { headers })).status).toBe(405);
    expect((await fetch(`${server.url}/unknown`, { headers })).status).toBe(404);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it('rejects non-loopback control records before sending a request', async () => {
    await expect(
      requestDevelopmentControl(record('https://example.com'), 'restart'),
    ).rejects.toThrow('本机');
    await expect(
      requestDevelopmentControl(record('http://127.0.0.1:12345/other-path'), 'stop'),
    ).rejects.toThrow('本机');
  });
});
