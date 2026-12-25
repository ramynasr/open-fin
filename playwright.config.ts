import { defineConfig, devices } from '@playwright/test';

// Own ports by default, so a running `pnpm dev` is never tested by accident.
const webPort = process.env.PORT || '5273';
const apiPort = process.env.API_PORT || '5373';
const baseURL = `http://127.0.0.1:${webPort}`;
const database = './data/e2e.db';

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL, trace: 'retain-on-failure' },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
  webServer: {
    // Vite, not the production build, so development-only routes can be tested too.
    command: `rm -f ${database} ${database}-wal ${database}-shm && pnpm seed && pnpm dev`,
    // Reaching the API through the web port proves both servers and the proxy.
    url: `${baseURL}/api/health`,
    env: { PORT: webPort, API_PORT: apiPort, OPENFIN_DB: database },
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
