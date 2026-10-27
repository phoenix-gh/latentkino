import { randomUUID } from 'node:crypto';

const MESSAGE_TYPE = 'mk-studio:development';

/** 确认通过只表示允许退出；必须等旧进程真正退出，才能启动使用同一数据库的新进程。 */
export function requestApplicationClose(application) {
  if (application.exitCode !== null || application.signalCode !== null)
    return Promise.resolve(true);
  if (!application.connected)
    return Promise.reject(new Error('开发控制连接已断开，保留当前应用。'));

  return new Promise((resolve, reject) => {
    const requestId = randomUUID();
    let accepted = false;
    let disconnectTimer;

    function cleanup() {
      clearTimeout(disconnectTimer);
      application.off('message', receive);
      application.off('exit', exited);
      application.off('error', failed);
      application.off('disconnect', disconnected);
    }

    function exited() {
      cleanup();
      resolve(true);
    }

    function failed(error) {
      cleanup();
      reject(error);
    }

    function receive(message) {
      if (
        message?.type !== MESSAGE_TYPE ||
        message.action !== 'close-result' ||
        message.requestId !== requestId
      )
        return;
      if (message.accepted === true) accepted = true;
      else if (message.accepted === false) {
        cleanup();
        resolve(false);
      }
    }

    function disconnected() {
      if (accepted) return;
      // 正常退出时 IPC 可能先断开、exit 后到；短暂等待只用于判断断连，不会强制结束应用。
      disconnectTimer = setTimeout(() => {
        if (application.exitCode !== null || application.signalCode !== null) exited();
        else failed(new Error('开发控制连接已断开，未结束当前应用。'));
      }, 250);
    }

    application.on('message', receive);
    application.once('exit', exited);
    application.once('error', failed);
    application.once('disconnect', disconnected);
    try {
      application.send({ type: MESSAGE_TYPE, action: 'close', requestId }, (error) => {
        if (error) failed(new Error(`无法请求正常关闭，保留当前应用：${error.message}`));
      });
    } catch (error) {
      failed(error);
    }
  });
}

/** 串行管理构建与重启；任何路径都不直接终止 Electron，以保留未保存和云任务确认。 */
export function createDevelopmentLifecycle({
  createRuntime,
  onStatus = () => {},
  onStopped = () => {},
  log = () => {},
  debounceMs = 250,
}) {
  let runtime = null;
  let application = null;
  let initializing = false;
  let expectedExit = false;
  let activeOperation = null;
  let startupPromise = null;
  let desiredOperation = null;
  let restartTimer;
  let generation = 0;
  let phase = 'starting';
  let lastError = null;
  let userDataPath = null;
  let dbPath = null;
  let buildSequence = 0;
  let completedBuildSequence = 0;
  let dismissedBuildSequence = 0;
  const building = new Set();
  const targetBuildSequences = new Map();
  const buildErrors = new Map();
  const settledWaiters = new Set();

  function getStatus() {
    return {
      phase,
      rendererUrl: runtime?.rendererUrl ?? null,
      electronPid: application?.pid ?? null,
      userDataPath,
      dbPath,
      lastError,
      building: [...building],
    };
  }

  function publish() {
    onStatus(getStatus());
  }

  function settleBuilds() {
    if (building.size) return;
    for (const resolve of settledWaiters) resolve();
    settledWaiters.clear();
  }

  function waitForBuilds() {
    if (!building.size) return Promise.resolve();
    return new Promise((resolve) => settledWaiters.add(resolve));
  }

  function scheduleRestart() {
    clearTimeout(restartTimer);
    if (
      initializing ||
      activeOperation ||
      building.size ||
      buildErrors.size ||
      !application ||
      completedBuildSequence <= dismissedBuildSequence
    )
      return;
    restartTimer = setTimeout(() => {
      void requestRestart().catch((error) => log(error.message));
    }, debounceMs);
  }

  async function initializeRuntime(forceDependencies) {
    initializing = true;
    const currentGeneration = ++generation;
    building.clear();
    buildErrors.clear();
    const isCurrent = () => generation === currentGeneration;
    runtime = createRuntime({
      forceDependencies,
      onBuildStart(target) {
        if (!isCurrent()) return;
        clearTimeout(restartTimer);
        building.add(target);
        targetBuildSequences.set(target, ++buildSequence);
        publish();
      },
      onBuildComplete(target) {
        if (!isCurrent()) return;
        building.delete(target);
        completedBuildSequence = Math.max(
          completedBuildSequence,
          targetBuildSequences.get(target) ?? 0,
        );
        buildErrors.delete(target);
        if (!buildErrors.size) lastError = null;
        settleBuilds();
        publish();
        scheduleRestart();
      },
      onBuildError(target, error) {
        if (!isCurrent()) return;
        building.delete(target);
        buildErrors.set(target, error);
        lastError = `${target} 构建失败：${error.message}`;
        clearTimeout(restartTimer);
        settleBuilds();
        log(lastError);
        publish();
      },
    });
    try {
      await runtime.initialize();
      await waitForBuilds();
    } finally {
      initializing = false;
    }
  }

  function launchApplication() {
    userDataPath = null;
    dbPath = null;
    const child = runtime.launchApplication();
    application = child;
    phase = 'starting';
    child.on('message', (message) => {
      if (child !== application || message?.type !== MESSAGE_TYPE) return;
      if (message.action === 'ready') {
        userDataPath = typeof message.userDataPath === 'string' ? message.userDataPath : null;
        dbPath = typeof message.dbPath === 'string' ? message.dbPath : null;
        if (!expectedExit) phase = 'running';
        log(`工作台已就绪，数据目录：${userDataPath ?? '未报告'}`);
        publish();
      } else if (message.action === 'restart') {
        void requestRestart({ full: true }).catch((error) => log(error.message));
      } else if (message.action === 'failed') {
        lastError = typeof message.message === 'string' ? message.message : '工作台启动失败。';
        if (!expectedExit) phase = 'error';
        log(lastError);
        publish();
      }
    });
    child.once('exit', (code) => {
      if (child !== application || expectedExit) return;
      application = null;
      clearTimeout(restartTimer);
      desiredOperation = null;
      phase = code ? 'error' : 'stopped';
      if (code) lastError = `Electron 已退出，退出码 ${code}。`;
      publish();
      void closeRuntime()
        .then(() => onStopped(code ?? 0))
        .catch((error) => log(error.message));
    });
    child.once('error', (error) => {
      lastError = `Electron 启动失败：${error.message}`;
      phase = 'error';
      publish();
      log(lastError);
    });
    publish();
  }

  async function closeRuntime() {
    clearTimeout(restartTimer);
    const previous = runtime;
    runtime = null;
    generation++;
    building.clear();
    buildErrors.clear();
    settleBuilds();
    if (previous) await previous.close();
  }

  async function initializeSession() {
    try {
      await initializeRuntime(true);
      // 初次构建期间收到退出请求时，不必再创建一个马上要关闭的窗口。
      if (desiredOperation?.kind !== 'stop') launchApplication();
      return getStatus();
    } catch (error) {
      lastError = error.message;
      phase = 'error';
      await closeRuntime();
      publish();
      throw error;
    }
  }

  function start() {
    startupPromise ??= initializeSession();
    return startupPromise;
  }

  function mergeOperation(previous, next) {
    if (!previous) return next;
    if (!next) return previous;
    if (previous.kind === 'stop' || next.kind === 'stop') return { kind: 'stop', full: false };
    return { kind: 'restart', full: previous.full || next.full };
  }

  async function drainOperations() {
    while (desiredOperation) {
      let operation = desiredOperation;
      desiredOperation = null;
      if (operation.kind === 'restart' && !operation.full) {
        await waitForBuilds();
        if (buildErrors.size) return { accepted: false, status: getStatus() };
      }
      expectedExit = true;
      try {
        if (application) {
          phase = 'awaiting-confirmation';
          log('已请求正常关闭；如有未保存内容，请在应用中选择。');
          publish();
          const accepted = await requestApplicationClose(application);
          if (!accepted) {
            desiredOperation = null;
            // 取消覆盖此刻已开始的整个构建批次，迟到的完成事件不能再次打断用户。
            dismissedBuildSequence = buildSequence;
            phase = 'running';
            log('已取消开发重启或退出，当前应用和草稿继续保留。');
            publish();
            return { accepted: false, status: getStatus() };
          }
        }
        application = null;
        operation = mergeOperation(operation, desiredOperation);
        desiredOperation = null;
        phase = 'restarting';
        publish();
        if (operation.kind === 'stop') {
          await closeRuntime();
          phase = 'stopped';
          publish();
          await onStopped(0);
          return { accepted: true, status: getStatus() };
        }
        if (operation.full) {
          await closeRuntime();
          await initializeRuntime(true);
        }
        await waitForBuilds();
        // 重建服务期间收到的新退出或配置请求先合并处理，避免创建随即又要关闭的窗口。
        if (desiredOperation) continue;
        if (buildErrors.size) throw new Error('构建尚未成功，未启动新的 Electron 进程。');
        launchApplication();
      } catch (error) {
        desiredOperation = null;
        lastError = error.message;
        phase = application ? 'running' : 'error';
        log(lastError);
        publish();
        return { accepted: false, status: getStatus() };
      } finally {
        expectedExit = false;
      }
    }
    return { accepted: true, status: getStatus() };
  }

  function enqueue(operation) {
    clearTimeout(restartTimer);
    if (phase === 'stopped') return Promise.resolve({ accepted: false, status: getStatus() });
    desiredOperation = mergeOperation(desiredOperation, operation);
    if (!activeOperation) {
      activeOperation = Promise.resolve()
        .then(async () => {
          // 控制入口会早于构建就绪开放；正常重启/退出必须排在初次初始化之后。
          if (startupPromise) await startupPromise;
          return drainOperations();
        })
        .finally(() => {
          activeOperation = null;
        });
    }
    return activeOperation;
  }

  function requestRestart({ full = false } = {}) {
    return enqueue({ kind: 'restart', full });
  }

  function requestStop() {
    return enqueue({ kind: 'stop', full: false });
  }

  return { start, requestRestart, requestStop, getStatus };
}
