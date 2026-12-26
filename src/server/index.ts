import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { openDatabase } from '../db/client.ts';
import { addDefaultCategories } from '../db/default-categories.ts';
import { createApp } from './app.ts';
import { apiUrl, readEnv } from './env.ts';
import { Access } from './features/access/service.ts';
import { cleanUp } from './features/attachments/storage.ts';
import { removeLeftovers } from './features/data/files.ts';
import { startFolderWatch } from './features/imports/folder.ts';
import { repairInherited } from './features/imports/repair.ts';
import { createHttpClient } from './features/sync/http.ts';
import { configureSync } from './features/sync/setup.ts';
import { clearLeftovers } from './features/sync/store.ts';
import { startDailyTimer } from './lib/hooks.ts';
import { LiveDatabase } from './lib/live-db.ts';

const env = readEnv(process.env);
const webRoot =
  process.env.NODE_ENV === 'production'
    ? fileURLToPath(new URL('../../dist', import.meta.url))
    : undefined;

configureSync({ http: env.demoBanks ? null : createHttpClient() });

const db = open(env.databasePath);
const access = new Access(db.path);
const app = createApp({ db, webRoot, access, allowedHosts: env.allowedHosts });
const options = {
  fetch: app.fetch,
  hostname: env.host,
  port: env.apiPort,
  // Room for a filter that is too long, so that the API can say so. Node would only drop it.
  serverOptions: { maxHeaderSize: 64 * 1024 },
};
let stopFolderWatch = () => {};
const server = serve(options, () => {
  console.log(`Open Fin is listening on ${apiUrl(env)}`);
  warnAboutAccess();
  startDailyTimer((work) => db.use(work));
  stopFolderWatch = startFolderWatch((work) => db.use(work));
});

server.on('error', stopWith);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    stopFolderWatch();
    server.close(() => {
      db.close();
      process.exit(0);
    });
  });
}

function open(path: string) {
  try {
    const db = openDatabase(path);
    addDefaultCategories(db);
    repairInherited(db);
    clearLeftovers(db);
    const live = new LiveDatabase(db);
    removeLeftovers(live.path);
    cleanUp(db);
    return live;
  } catch (error) {
    return stopWith(error as Error);
  }
}

/** For what the owner should know about the password. The app says it as well. */
function warnAboutAccess() {
  const isOnlyHere = /^(127\.|localhost$|::1$)/.test(env.host);
  try {
    if (!access.hasPassword && !isOnlyHere) {
      console.warn('Anyone on your network can open it. Set a password under Settings, Password.');
    }
  } catch (error) {
    console.warn((error as Error).message);
  }
}

function stopWith(error: Error): never {
  console.error(`Open Fin could not start: ${error.message}`);
  process.exit(1);
}
