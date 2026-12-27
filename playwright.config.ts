import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { shiftToTestDate, shiftVariable } from './e2e/clock';

// Behind UTC, so that a date that shifts by a time zone fails here and in CI alike. The servers
// inherit it, as the browser and the server agree on today's date in real use.
const timezoneId = 'America/Toronto';
process.env.TZ = timezoneId;

// The workers load this file as well, with the environment and the clock that are set here.
const clockShift = process.env[shiftVariable] ? null : shiftToTestDate();
if (clockShift) {
  process.env[shiftVariable] = clockShift;
  const moveClock = `--import=${pathToFileURL(resolve('e2e/move-clock.ts'))}`;
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${moveClock}`;
}

// Each worker starts its own server, database and browser (see e2e/test.ts), about 0.7 GB apiece.
// Playwright would otherwise start one per two cores, which several checkouts running at once
// cannot afford. CI keeps Playwright's default.
const workers =
  process.env.CI && process.platform !== 'darwin'
    ? undefined
    : Number(process.env.OPENFIN_E2E_WORKERS) || 1;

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
      grepInvert: /@phone-only\b/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'phone',
      grepInvert: /@desktop-only\b/,
      testIgnore: ['**/serving.spec.ts', '**/harness.spec.ts'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
});
