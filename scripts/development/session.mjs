import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';

function isMissing(error) {
  return error?.code === 'ENOENT';
}

function isSessionIdentity(record) {
  return (
    record !== null &&
    typeof record === 'object' &&
    Number.isSafeInteger(record.pid) &&
    record.pid > 0 &&
    typeof record.projectRoot === 'string' &&
    record.projectRoot.length > 0 &&
    typeof record.sessionId === 'string' &&
    record.sessionId.length > 0
  );
}

async function readOptionalFile(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // 无权限探测不能等同于进程已退出，否则可能覆盖仍在运行的会话。
    if (error?.code === 'ESRCH') return false;
    return true;
  }
}

function activeSessionError(existing) {
  const error = new Error('已有开发会话正在启动或运行，请使用开发重启命令。');
  error.code = 'DEVELOPMENT_ALREADY_RUNNING';
  error.existing = existing;
  return error;
}

export async function readDevelopmentSession(directory) {
  const content = await readOptionalFile(join(resolve(directory), 'session.json'));
  if (content === null) return null;
  let record;
  try {
    record = JSON.parse(content);
  } catch (error) {
    throw new Error('开发会话记录无法读取，请确认旧开发会话已经退出。', { cause: error });
  }
  if (
    !isSessionIdentity(record) ||
    typeof record.token !== 'string' ||
    !record.token ||
    typeof record.controlUrl !== 'string' ||
    !record.controlUrl
  ) {
    throw new Error('开发会话记录不完整，请确认旧开发会话已经退出。');
  }
  return record;
}

/** 独占锁先于任何构建与服务操作；失效会话只清理本目录的两个状态文件。 */
export async function claimDevelopmentSession({
  directory,
  projectRoot,
  pid = process.pid,
  isProcessAlive = processIsAlive,
}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('开发会话进程编号无效。');
  const sessionDirectory = resolve(directory);
  const lockPath = join(sessionDirectory, 'session.lock');
  const recordPath = join(sessionDirectory, 'session.json');
  const identity = { sessionId: randomUUID(), pid, projectRoot: resolve(projectRoot) };
  await mkdir(sessionDirectory, { recursive: true });

  for (let attempt = 0; attempt < 4; attempt++) {
    const existing = await readDevelopmentSession(sessionDirectory);
    if (existing && (await isProcessAlive(existing.pid))) throw activeSessionError(existing);
    let lock;
    try {
      lock = await open(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const lockContent = await readOptionalFile(lockPath);
      if (lockContent === null) continue;
      let previous;
      try {
        previous = JSON.parse(lockContent);
      } catch {
        // 另一启动器可能刚创建锁、尚未写完，不能把空锁当作失效锁删除。
        throw activeSessionError(existing);
      }
      if (!isSessionIdentity(previous) || (await isProcessAlive(previous.pid))) {
        throw activeSessionError(existing);
      }
      if ((await readOptionalFile(lockPath)) !== lockContent) continue;
      try {
        await unlink(lockPath);
      } catch (unlinkError) {
        if (!isMissing(unlinkError)) throw unlinkError;
      }
      continue;
    }

    try {
      await lock.writeFile(JSON.stringify(identity));
    } catch (error) {
      await lock.close();
      await unlink(lockPath).catch(() => {});
      throw error;
    }
    await lock.close();

    // 只有取得新锁的一方可以移除旧记录，避免并发回收者误删新会话。
    const previousRecord = await readDevelopmentSession(sessionDirectory);
    if (previousRecord && previousRecord.sessionId !== identity.sessionId) {
      await unlink(recordPath).catch((error) => {
        if (!isMissing(error)) throw error;
      });
    }
    let releasing = false;
    let writes = Promise.resolve();

    async function ownsLock() {
      const content = await readOptionalFile(lockPath);
      if (content === null) return false;
      try {
        return JSON.parse(content).sessionId === identity.sessionId;
      } catch {
        return false;
      }
    }

    function write(record) {
      if (releasing) return Promise.reject(new Error('开发会话已经结束。'));
      const operation = writes.then(async () => {
        if (!(await ownsLock())) throw new Error('开发会话已由其他进程接管。');
        const updated = { ...record, ...identity };
        if (
          typeof updated.token !== 'string' ||
          !updated.token ||
          typeof updated.controlUrl !== 'string' ||
          !updated.controlUrl
        ) {
          throw new Error('开发会话缺少本机控制地址或令牌。');
        }
        const temporaryPath = join(sessionDirectory, `session.${identity.sessionId}.tmp`);
        try {
          await writeFile(temporaryPath, JSON.stringify(updated, null, 2), { mode: 0o600 });
          await rename(temporaryPath, recordPath);
        } finally {
          await unlink(temporaryPath).catch((error) => {
            if (!isMissing(error)) throw error;
          });
        }
        return updated;
      });
      writes = operation.catch(() => {});
      return operation;
    }

    async function release() {
      releasing = true;
      await writes;
      if (!(await ownsLock())) return;
      const currentRecord = await readDevelopmentSession(sessionDirectory);
      if (currentRecord?.sessionId === identity.sessionId) {
        await unlink(recordPath).catch((error) => {
          if (!isMissing(error)) throw error;
        });
      }
      await unlink(lockPath).catch((error) => {
        if (!isMissing(error)) throw error;
      });
    }

    return { sessionId: identity.sessionId, directory: sessionDirectory, write, release };
  }
  throw new Error('开发会话正由其他启动器更新，请稍后重试。');
}

function tokensMatch(received, expected) {
  const receivedBytes = Buffer.from(received ?? '');
  const expectedBytes = Buffer.from(`Bearer ${expected}`);
  return (
    receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes)
  );
}

export async function createDevelopmentControlServer({
  token,
  getStatus,
  onRestart,
  onStop,
  onError = console.error,
}) {
  if (typeof token !== 'string' || !token) throw new Error('开发控制令牌不能为空。');
  function reportError(error) {
    try {
      onError(error);
    } catch {
      // 记录错误的回调失败不能转为未处理拒绝，也不能终止等待用户确认的应用。
    }
  }
  const server = createServer((request, response) => {
    function respond(status, value) {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      response.end(JSON.stringify(value));
    }
    if (!tokensMatch(request.headers.authorization, token)) {
      respond(401, { error: '开发控制令牌无效。' });
      return;
    }
    const route = request.url;
    const action = route === '/restart' ? onRestart : route === '/stop' ? onStop : null;
    if (route === '/status') {
      if (request.method !== 'GET') {
        respond(405, { error: '不支持的开发控制请求。' });
        return;
      }
      Promise.resolve()
        .then(() => getStatus())
        .then((status) => respond(200, status))
        .catch((error) => {
          reportError(error);
          respond(500, { error: '读取开发状态失败。' });
        });
      return;
    }
    if (!action) {
      respond(404, { error: '开发控制入口不存在。' });
      return;
    }
    if (request.method !== 'POST') {
      respond(405, { error: '不支持的开发控制请求。' });
      return;
    }
    // 立即确认收到请求；真正关闭仍需应用中的未保存与云任务确认完成。
    respond(202, { accepted: true });
    Promise.resolve().then(action).catch(reportError);
  });
  await new Promise((resolveListening, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolveListening();
    });
  });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolveClosed, reject) => {
        server.close((error) => (error ? reject(error) : resolveClosed()));
        server.closeIdleConnections();
      }),
  };
}

export async function requestDevelopmentControl(record, action) {
  let controlUrl;
  try {
    controlUrl = new URL(record.controlUrl);
  } catch {
    throw new Error('开发控制地址必须是本机地址。');
  }
  if (
    controlUrl.protocol !== 'http:' ||
    controlUrl.hostname !== '127.0.0.1' ||
    !controlUrl.port ||
    controlUrl.pathname !== '/' ||
    controlUrl.search ||
    controlUrl.hash ||
    controlUrl.username ||
    controlUrl.password ||
    typeof record.token !== 'string' ||
    !record.token
  ) {
    throw new Error('开发控制地址必须是带令牌的本机地址。');
  }
  if (!['status', 'restart', 'stop'].includes(action)) throw new Error('开发控制操作无效。');
  const response = await fetch(new URL(`/${action}`, controlUrl), {
    method: action === 'status' ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${record.token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '开发控制请求失败。');
  return result;
}
