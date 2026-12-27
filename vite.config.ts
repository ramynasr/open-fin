import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { shiftToTestDate, shiftVariable } from './e2e/clock.ts';
import { apiUrl, readEnv } from './src/server/env.ts';
import routes from './tsr.config.json' with { type: 'json' };

const env = readEnv(process.env);
const clockShift = shiftToTestDate();
const fromRepo = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: 'src/web',
  plugins: [
    tanstackRouter({
      ...routes,
      target: 'react',
      quoteStyle: 'single',
      // The plugin resolves paths against Vite's root, `pnpm routes` against the repository.
      routesDirectory: fromRepo(routes.routesDirectory),
      generatedRouteTree: fromRepo(routes.generatedRouteTree),
      autoCodeSplitting: true,
    }),
    react(),
    tailwindcss(),
  ],
  resolve: { alias: { '@': fromRepo('./src') } },
  build: { outDir: '../../dist', emptyOutDir: true },
  server: {
    host: env.host,
    allowedHosts: env.allowedHosts,
    port: env.webPort,
    strictPort: true,
    // Vite can serve any file in the repository by default, which would include the database.
    fs: { allow: [fromRepo('./src'), fromRepo('./node_modules')] },
    // Keep the browser's Host header, which the API compares with Origin.
    proxy: { '/api': { target: apiUrl(env), changeOrigin: false } },
  },
  test: {
    root: '.',
    // Vitest would otherwise start one worker per core. CI keeps that default.
    maxWorkers:
      process.env.CI && process.platform !== 'darwin'
        ? undefined
        : Number(process.env.OPENFIN_TEST_WORKERS) || 2,
    // For a machine that is busy with other work. Only a test that hangs takes this long.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Behind UTC, so that a date that shifts by a time zone fails here and in CI alike.
    env: { TZ: 'America/Toronto', ...(clockShift && { [shiftVariable]: clockShift }) },
    setupFiles: clockShift ? ['./e2e/move-clock.ts'] : [],
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/{server,db,shared}/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          environment: 'happy-dom',
          setupFiles: ['./src/web/test-setup.ts'],
          include: ['src/web/**/*.test.{ts,tsx}'],
        },
      },
    ],
  },
});
