import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30000,
  workers: 1,
  use: { trace: { mode: 'retain-on-failure', screenshots: false, snapshots: true, sources: true } },
});
