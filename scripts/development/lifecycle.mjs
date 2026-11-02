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

/**
 * 请求应用在原窗口里替换后台任务进程。界面不关闭，未保存的编辑不受影响，所以不需要确认；
 * 应用等进行中的请求结束后才替换，因此这里不设超时。
 */
export function requestRunnerReload(application) {
  if (!application.connected)
    return Promise.reject(new Error('开发控制连接已断开，未替换后台任务进程。'));
  return new Promise((resolve, reject) => {
    const requestId = randomUUID();

    function cleanup() {
      application.off('message', receive);
      application.off('exit', interrupted);
      application.off('disconnect', interrupted);
    }

    function receive(message) {
      if (
        message?.type !== MESSAGE_TYPE ||
        message.action !== 'runner-reloaded' ||
        message.requestId !== requestId
      )
        return;
      cleanup();
      if (message.ok === true) resolve();
      else reject(new Error(`后台任务进程替换失败：${message.message ?? '未知原因'}`));
    }

    function interrupted() {
      cleanup();
      reject(new Error('应用已退出，未完成后台任务进程替换。'));
    }

    application.on('message', receive);
    application.once('exit', interrupted);
    application.once('disconnect', interrupted);
    try {
      application.send({ type: MESSAGE_TYPE, action: 'reload-runner', requestId }, (error) => {
        if (!error) return;
        cleanup();
        reject(new Error(`无法请求替换后台任务进程：${error.message}`));
      });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/**
 * 串行管理构建与重启；任何路径都不直接终止 Electron，以保留未保存和云任务确认。
 * 只有后台任务进程（runner）的产物变化时，在原窗口里替换该进程；主进程或预加载脚本变化才完整重启。
 * 重新构建但产物内容没变时不做任何事。界面代码由 Vite 开发服务器热更新，不经过这里。
 */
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
  /** 上次启动或替换之后产物内容有变化的构建目标。 */
  const changedTargets = new Set();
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
      const operation = onlyRunnerChanged() ? requestRunnerUpdate() : requestRestart();
      void operation.catch((error) => log(error.message));
    }, debounceMs);
  }

  function onlyRunnerChanged() {
    return changedTargets.size > 0 && [...changedTargets].every((target) => target === 'runner');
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
      onBuildComplete(target, { changed = true } = {}) {
        if (!isCurrent()) return;
        building.delete(target);
        // 产物与运行中的版本一致时（如只改了界面代码共用的类型），不触发重启或替换。
        if (changed) {
          changedTargets.add(target);
          completedBuildSequence = Math.max(
            completedBuildSequence,
            targetBuildSequences.get(target) ?? 0,
          );
        }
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
    // 新进程加载此刻的全部产物，之前完成的构建都不需要再触发重启或替换。
    changedTargets.clear();
    dismissedBuildSequence = buildSequence;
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
    // 替换后台进程被完整重启覆盖：重启后新进程本来就加载最新产物。
    if (previous.kind === 'reload-runner') return next;
    if (next.kind === 'reload-runner') return previous;
    return { kind: 'restart', full: previous.full || next.full };
  }

  async function drainOperations() {
    while (desiredOperation) {
      let operation = desiredOperation;
      desiredOperation = null;
      if (operation.kind === 'reload-runner') {
        await waitForBuilds();
        if (buildErrors.size) return { accepted: false, status: getStatus() };
        // 等构建期间主进程或预加载脚本也变了，改为完整重启。
        if (onlyRunnerChanged()) {
          await reloadRunner();
          continue;
        }
        if (!changedTargets.size || !application) continue;
        operation = { kind: 'restart', full: false };
      }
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

  async function reloadRunner() {
    if (!application) return;
    const reloadedSequence = completedBuildSequence;
    changedTargets.delete('runner');
    log('后台任务代码已更新，正在原窗口中替换后台任务进程。');
    try {
      await requestRunnerReload(application);
      dismissedBuildSequence = Math.max(dismissedBuildSequence, reloadedSequence);
      log('后台任务进程已替换，界面和未保存内容保持不变。');
    } catch (error) {
      changedTargets.add('runner');
      dismissedBuildSequence = Math.max(dismissedBuildSequence, reloadedSequence);
      lastError = error.message;
      log(lastError);
    }
    publish();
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
          // 处理期间又有构建完成时补一次调度；已被取消或已加载的构建不会重复触发。
          scheduleRestart();
        });
    }
    return activeOperation;
  }

  function requestRestart({ full = false } = {}) {
    return enqueue({ kind: 'restart', full });
  }

  function requestRunnerUpdate() {
    return enqueue({ kind: 'reload-runner', full: false });
  }

  function requestStop() {
    return enqueue({ kind: 'stop', full: false });
  }

  return { start, requestRestart, requestStop, getStatus };
}
