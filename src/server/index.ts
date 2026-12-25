import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { readEnv } from './env.ts';

const env = readEnv(process.env);
const webRoot =
  process.env.NODE_ENV === 'production'
    ? fileURLToPath(new URL('../../dist', import.meta.url))
    : undefined;

const server = serve(
  { fetch: createApp({ webRoot }).fetch, hostname: env.host, port: env.apiPort },
  ({ address, port }) => console.log(`Open Fin is listening on http://${address}:${port}`),
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
