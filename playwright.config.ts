import { defineConfig } from '@playwright/test';
// 既有场景使用中文控件名，语言专属场景可为隔离应用指定其他系统语言。
process.env.MK_STUDIO_TEST_LOCALES ??= 'zh-CN';
export default defineConfig({
  testDir: 'tests/e2e',
  // 测试窗口在后台时 Electron 会降低动画帧率，单次点击需等待 2–4 秒才稳定；30 秒不足以完成多步流程。
  timeout: 90000,
  workers: 1,
  use: { trace: { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true } },
});
