import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120000,
  workers: 1,
  reporter: 'list',
  use: { viewport: { width: 1400, height: 860 }, baseURL: process.env.E2E_BASE_URL },
});
