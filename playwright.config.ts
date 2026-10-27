import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  // 测试窗口在后台时 Electron 会降低动画帧率，单次点击需等待 2–4 秒才稳定；30 秒不足以完成多步流程。
  timeout: 90000,
  workers: 1,
  use: { trace: { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true } },
});
