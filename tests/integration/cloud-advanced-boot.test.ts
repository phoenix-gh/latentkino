import { test, expect, vi } from 'vitest';
import { withContinuousFixture } from '../helpers/continuous-fixture';
import { SettingsService } from '../../src/features/settings/service';
import { EncryptedSecretStore } from '../../src/storage/secret-store';
import { CloudService } from '../../src/features/cloud/service';
import { XiangongClient } from '../../src/features/cloud/xiangong-client';
import { StudioError } from '../../src/shared/domain';
import { isBootRetryActive } from '../../src/features/cloud/types';
async function fixture(f: any) {
  const vault = new EncryptedSecretStore(f.db, Buffer.alloc(32, 3)),
    settings = new SettingsService(f.db, f.root, vault),
    client = new XiangongClient('token');
  let status = 'shutdown';
  const get = vi
      .spyOn(client, 'get')
      .mockImplementation(async (id) => ({ id, name: 'GPU', status })),
    boot = vi.spyOn(client, 'boot').mockResolvedValue(undefined);
  const make = () =>
      new CloudService(
        f.db,
        settings,
        vault,
        () => {},
        () => client,
      ),
    cloud = make(),
    a = await cloud.savePlatformSettings({ name: 'A', token: 'token' }),
    service = await cloud.connect({
      accountId: a.id,
      instanceId: 'i',
      name: 'GPU',
      baseUrl: 'http://127.0.0.1:1',
      headers: [],
      autoShutdown: false,
    });
  return {
    cloud,
    make,
    service,
    boot,
    get,
    setStatus: (s: string) => {
      status = s;
    },
    state: () => cloud.list().runtimes[0],
  };
}
const noGpu = () => new StudioError('CLOUD_NO_GPU', '暂无可用 GPU');
test('advanced boot retries only every three seconds and stops sending once accepted', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      x.boot
        .mockRejectedValueOnce(noGpu())
        .mockRejectedValueOnce(noGpu())
        .mockResolvedValue(undefined);
      await x.cloud.advancedBoot(x.service.id);
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(x.boot).toHaveBeenCalledTimes(1);
      expect(x.state().bootRetry).toMatchObject({ status: 'waiting', attempts: 1 });
      await expect(x.cloud.prepare(x.service.id)).resolves.toBe('waiting_instance');
      expect(x.boot).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2999);
      expect(x.boot).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(x.boot).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(3000);
      expect(x.boot).toHaveBeenCalledTimes(3);
      expect(x.state().bootRetry?.status).toBe('accepted');
      expect(x.state().operation).toMatchObject({ kind: 'boot', uncertain: false });
      await vi.advanceTimersByTimeAsync(30000);
      expect(x.boot).toHaveBeenCalledTimes(3);
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('cancel stops pending retries and queued tasks do not silently restart the instance', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      x.boot.mockRejectedValue(noGpu());
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(x.cloud.exitNotice().pending).toBe(1);
      x.cloud.cancelBoot(x.service.id);
      expect(x.cloud.exitNotice().pending).toBe(0);
      await vi.advanceTimersByTimeAsync(9000);
      expect(x.boot).toHaveBeenCalledTimes(1);
      await expect(x.cloud.prepare(x.service.id)).rejects.toMatchObject({
        code: 'CLOUD_BOOT_CANCELLED',
      });
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(x.boot).toHaveBeenCalledTimes(2);
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('cancel during a status read prevents a new boot command', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      let release!: (v: any) => void;
      x.get.mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      );
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      x.cloud.cancelBoot(x.service.id);
      release({ id: 'i', name: 'GPU', status: 'shutdown' });
      await vi.advanceTimersByTimeAsync(10000);
      expect(x.boot).not.toHaveBeenCalled();
      expect(x.state().bootRetry?.status).toBe('cancelled');
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('cancel during a rejected request cannot schedule another retry', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      let reject!: (e: any) => void;
      x.boot.mockImplementationOnce(
        () =>
          new Promise((_, r) => {
            reject = r;
          }),
      );
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      expect(x.boot).toHaveBeenCalledTimes(1);
      x.cloud.cancelBoot(x.service.id);
      reject(noGpu());
      await vi.advanceTimersByTimeAsync(10000);
      expect(x.boot).toHaveBeenCalledTimes(1);
      expect(x.state().bootRetry?.status).toBe('cancelled');
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test.each(['CLOUD_REJECTED', 'CLOUD_COMMAND_UNCERTAIN'])(
  'advanced boot stops on %s instead of retrying',
  async (code) =>
    withContinuousFixture(async (f) => {
      vi.useFakeTimers();
      const x = await fixture(f);
      try {
        x.boot.mockRejectedValue(new StudioError(code, 'failure'));
        await x.cloud.advancedBoot(x.service.id);
        await vi.advanceTimersByTimeAsync(20000);
        expect(x.boot).toHaveBeenCalledTimes(1);
        expect(x.state().bootRetry?.status).toBe('stopped');
        expect(!!x.state().operation).toBe(code === 'CLOUD_COMMAND_UNCERTAIN');
      } finally {
        x.cloud.dispose();
        vi.useRealTimers();
      }
    }),
);
test('reopening the application does not silently resume advanced boot', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      x.boot.mockRejectedValue(noGpu());
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      x.cloud.dispose();
      const reopened = x.make();
      expect(isBootRetryActive(reopened.list().runtimes[0])).toBe(false);
      expect(reopened.list().runtimes[0].bootRetry?.status).toBe('stopped');
      await vi.advanceTimersByTimeAsync(10000);
      expect(x.boot).toHaveBeenCalledTimes(1);
      reopened.dispose();
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));

test('cancelled in-flight success is still tracked without sending another boot', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      let accept!: () => void;
      x.boot.mockImplementationOnce(
        () =>
          new Promise<void>((r) => {
            accept = r;
          }),
      );
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      x.cloud.cancelBoot(x.service.id);
      accept();
      await vi.advanceTimersByTimeAsync(9000);
      expect(x.boot).toHaveBeenCalledTimes(1);
      expect(x.state().bootRetry?.status).toBe('cancelled');
      expect(x.state().operation).toMatchObject({ kind: 'boot', uncertain: false });
      await expect(x.cloud.advancedBoot(x.service.id)).rejects.toMatchObject({
        code: 'CLOUD_COMMAND_PENDING',
      });
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('shutdown cannot conflict with an active advanced boot', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      x.boot.mockRejectedValue(noGpu());
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      await expect(x.cloud.shutdown(x.service.id)).rejects.toMatchObject({
        code: 'CLOUD_BOOT_RETRY_ACTIVE',
      });
      await expect(x.cloud.scheduleShutdown(x.service.id, true)).rejects.toMatchObject({
        code: 'CLOUD_BOOT_RETRY_ACTIVE',
      });
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));

test('GPU shortage retries preserve an automatic shutdown armed by a waiting task', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      await x.cloud.setAutoShutdown(x.service.id, true);
      x.boot
        .mockRejectedValueOnce(noGpu())
        .mockRejectedValueOnce(noGpu())
        .mockResolvedValue(undefined);
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      x.cloud.armAutoShutdown(x.service.id);
      expect(x.state().shutdownRequested).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(x.state().bootRetry?.status).toBe('waiting');
      expect(x.state().shutdownRequested).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(x.state().bootRetry?.status).toBe('accepted');
      expect(x.state().shutdownRequested).toBe(true);
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('cancel invalidates a duplicate start queued behind an in-flight status read', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      let release!: (v: any) => void;
      x.get.mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      );
      await x.cloud.advancedBoot(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      const duplicate = x.cloud.advancedBoot(x.service.id);
      x.cloud.cancelBoot(x.service.id);
      release({ id: 'i', name: 'GPU', status: 'shutdown' });
      await duplicate;
      await vi.advanceTimersByTimeAsync(9000);
      expect(x.state().bootRetry?.status).toBe('cancelled');
      expect(x.boot).not.toHaveBeenCalled();
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
test('cancel also invalidates an initial start queued behind a separate refresh', async () =>
  withContinuousFixture(async (f) => {
    vi.useFakeTimers();
    const x = await fixture(f);
    try {
      let release!: (v: any) => void;
      x.get.mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }),
      );
      const refresh = x.cloud.refresh(x.service.id);
      await vi.advanceTimersByTimeAsync(0);
      const start = x.cloud.advancedBoot(x.service.id);
      x.cloud.cancelBoot(x.service.id);
      release({ id: 'i', name: 'GPU', status: 'shutdown' });
      await refresh;
      await start;
      await vi.advanceTimersByTimeAsync(9000);
      expect(isBootRetryActive(x.state())).toBe(false);
      expect(x.boot).not.toHaveBeenCalled();
    } finally {
      x.cloud.dispose();
      vi.useRealTimers();
    }
  }));
