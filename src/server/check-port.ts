/**
 * Runs before `pnpm dev`. `node --watch` outlives a server that cannot start, so without this
 * check Vite would come up and proxy /api to whatever program already owns the port.
 */
import { once } from 'node:events';
import { createServer } from 'node:net';
import { apiUrl, readEnv } from './env.ts';

const env = readEnv(process.env);
// With a wildcard host, another program can still own the loopback address the proxy uses.
const proxied = new URL(apiUrl(env)).hostname.replace(/^\[|\]$/g, '');

for (const host of new Set([env.host, proxied])) {
  try {
    const probe = createServer().listen(env.apiPort, host);
    await once(probe, 'listening');
    probe.close();
    await once(probe, 'close');
  } catch (error) {
    const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
    console.error(
      taken
        ? `Port ${env.apiPort} is already in use. Stop that program, or set API_PORT to a free port.`
        : `Cannot listen on ${host}:${env.apiPort}: ${(error as Error).message}`,
    );
    process.exit(1);
  }
}
