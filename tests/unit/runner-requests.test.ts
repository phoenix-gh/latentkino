import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPendingRequests } from '../../src/main/runner-requests';

const TIMEOUT = { ok: false, error: { code: 'REQUEST_TIMEOUT' } };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('后台进程持续报告处理中时，长时间的请求不会被判定超时', () => {
  const requests = createPendingRequests({ unresponsiveMs: 1000, timeoutResult: () => TIMEOUT });
  const resolve = vi.fn();
  requests.start(1, resolve);
  for (let index = 0; index < 10; index += 1) {
    vi.advanceTimersByTime(900);
    requests.touch(1);
  }
  expect(resolve).not.toHaveBeenCalled();
  requests.settle(1, { ok: true, value: '模型结果' });
  expect(resolve).toHaveBeenCalledWith({ ok: true, value: '模型结果' });
  vi.advanceTimersByTime(5000);
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('后台进程停止报告后才判定超时，晚到的结果不再交给界面', () => {
  const requests = createPendingRequests({ unresponsiveMs: 1000, timeoutResult: () => TIMEOUT });
  const resolve = vi.fn();
  requests.start(1, resolve);
  vi.advanceTimersByTime(999);
  expect(resolve).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(resolve).toHaveBeenCalledWith(TIMEOUT);
  requests.settle(1, { ok: true, value: '晚到' });
  requests.touch(1);
  expect(resolve).toHaveBeenCalledTimes(1);
});

test('后台进程退出时所有等待中的请求都得到结果', () => {
  const requests = createPendingRequests({ unresponsiveMs: 1000, timeoutResult: () => TIMEOUT });
  const first = vi.fn();
  const second = vi.fn();
  requests.start(1, first);
  requests.start(2, second);
  requests.failAll({ ok: false, error: { code: 'RUNNER_EXITED' } });
  expect(first).toHaveBeenCalledWith({ ok: false, error: { code: 'RUNNER_EXITED' } });
  expect(second).toHaveBeenCalledWith({ ok: false, error: { code: 'RUNNER_EXITED' } });
  vi.advanceTimersByTime(5000);
  expect(first).toHaveBeenCalledTimes(1);
});

test('等待空闲：没有请求时立即完成，有请求时等最后一个结束', async () => {
  const requests = createPendingRequests({ unresponsiveMs: 1000, timeoutResult: () => TIMEOUT });
  await expect(requests.whenIdle()).resolves.toBeUndefined();
  requests.start(1, vi.fn());
  requests.start(2, vi.fn());
  const idle = vi.fn();
  void requests.whenIdle().then(idle);
  requests.settle(1, { ok: true });
  await Promise.resolve();
  expect(idle).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  await Promise.resolve();
  expect(idle).toHaveBeenCalledOnce();
});
