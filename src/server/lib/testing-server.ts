import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { join } from 'node:path';

/** Starts the real server on a database file, and gives what `look` finds at the moment it begins to answer. */
export async function startServer<T>(path: string, look: () => T): Promise<T> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const server = spawn(process.execPath, [join(process.cwd(), 'src/server/index.ts')], {
    env: { ...process.env, NODE_ENV: 'test', OPENFIN_DB: path, API_PORT: String(port) },
  });
  const ended = once(server, 'exit');
  let output = '';
  try {
    return await new Promise((resolve, reject) => {
      server.stderr.on('data', (text) => {
        output += text;
      });
      server.stdout.on('data', (text) => {
        if (String(text).includes('is listening on')) resolve(look());
      });
      server.once('exit', () => reject(new Error(`The server ended early: ${output}`)));
    });
  } finally {
    server.kill('SIGKILL');
    await ended;
  }
}
