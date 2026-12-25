import { defineConfig, devices } from '@playwright/test';

// Behind UTC, so that a date that shifts by a time zone fails here and in CI alike. The servers
// inherit it, as the browser and the server agree on today's date in real use.
const timezoneId = 'America/Toronto';
process.env.TZ = timezoneId;

// Each worker starts its own server, database and browser (see e2e/test.ts), about 0.7 GB apiece.
// Playwright would otherwise start one per two cores, which several checkouts running at once
// cannot afford. CI keeps Playwright's default.
const workers = process.env.CI ? undefined : Number(process.env.OPENFIN_E2E_WORKERS) || 3;

export default defineConfig({
  testDir: './e2e',
  workers,
  globalSetup: './e2e/global-setup.ts',
  outputDir: './test-results',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure', timezoneId },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'phone',
      testIgnore: '**/serving.spec.ts',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
});
