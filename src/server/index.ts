import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { apiUrl, readEnv } from './env.ts';

const env = readEnv(process.env);
const webRoot =
  process.env.NODE_ENV === 'production'
    ? fileURLToPath(new URL('../../dist', import.meta.url))
    : undefined;

const app = createApp({ webRoot, allowedHosts: env.allowedHosts });
const server = serve({ fetch: app.fetch, hostname: env.host, port: env.apiPort }, () =>
  console.log(`Open Fin is listening on ${apiUrl(env)}`),
);

server.on('error', (error) => {
  console.error(`Open Fin could not start: ${error.message}`);
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
