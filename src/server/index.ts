import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { closeDatabase, openDatabase } from '../db/client.ts';
import { addDefaultCategories } from '../db/default-categories.ts';
import { createApp } from './app.ts';
import { apiUrl, readEnv } from './env.ts';
import { createHttpClient } from './features/sync/http.ts';
import { configureSync } from './features/sync/setup.ts';
import { clearLeftovers } from './features/sync/store.ts';
import { startDailyTimer } from './lib/hooks.ts';

const env = readEnv(process.env);
const webRoot =
  process.env.NODE_ENV === 'production'
    ? fileURLToPath(new URL('../../dist', import.meta.url))
    : undefined;

configureSync({ http: env.demoBanks ? null : createHttpClient() });

const db = open(env.databasePath);
const app = createApp({ db, webRoot, allowedHosts: env.allowedHosts });
const options = {
  fetch: app.fetch,
  hostname: env.host,
  port: env.apiPort,
  // Room for a filter that is too long, so that the API can say so. Node would only drop it.
  serverOptions: { maxHeaderSize: 64 * 1024 },
};
const server = serve(options, () => {
  console.log(`Open Fin is listening on ${apiUrl(env)}`);
  startDailyTimer(db);
});

server.on('error', stopWith);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () =>
    server.close(() => {
      closeDatabase(db);
      process.exit(0);
    }),
  );
}

function open(path: string) {
  try {
    const db = openDatabase(path);
    addDefaultCategories(db);
    clearLeftovers(db);
    return db;
  } catch (error) {
    return stopWith(error as Error);
  }
}

function stopWith(error: Error): never {
  console.error(`Open Fin could not start: ${error.message}`);
  process.exit(1);
}
