import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  keptOutput,
  lastOutput,
  onFreePort,
  run,
  started,
  startServer,
  stop,
  viteCacheFolder,
} from './server';
import { expect, startVite, test } from './test';

// What the other specs rely on: their servers.

/** Runs a few lines in a Node process of its own, which `stop` can end. */
const script = (lines: string) =>
  spawn(process.execPath, ['-e', lines], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });

test('a server whose port is taken at the last moment starts on another one', async ({ app }) => {
  const starts = {
    app: startServer,
    vite: (port: number) => startVite(port, app.url, join(viteCacheFolder(), 'harness')),
  };
  for (const [name, start] of Object.entries(starts)) {
    const other = createServer();
    const tried: number[] = [];
    try {
      const server = await onFreePort(async (port) => {
        tried.push(port);
        if (tried.length === 1) await once(other.listen(port, '127.0.0.1'), 'listening');
        return start(port);
      });
      try {
        expect(tried, name).toHaveLength(2);
        expect(server.url, name).toBe(`http://127.0.0.1:${tried[1]}`);
        expect((await fetch(`${server.url}/api/health`)).status, name).toBe(200);
      } finally {
        await server.stop();
      }
    } finally {
      other.close();
    }
  }
});

test('a server that fails for another reason is not started again', async () => {
  let count = 0;
  const start = onFreePort(async () => {
    count += 1;
    throw new Error('The database is broken');
  });
  await expect(start).rejects.toThrow('The database is broken');
  expect(count).toBe(1);
});

test('a script that does not start in time, or ends before, fails', async () => {
  const server = run('start', { API_PORT: 'none' });
  await expect(started(server, 'is listening on')).rejects.toThrow('It ended early');
  // Written as it ended, and there for the message all the same.
  expect(server.output()).toContain('API_PORT must be a port number');

  const child = script('console.log("busy"); setInterval(() => {}, 1000)');
  const busy = { child, output: lastOutput(child) } as unknown as ReturnType<typeof run>;
  try {
    await started(busy, 'busy');
    expect(child.stdout.listenerCount('data'), 'only what keeps the output').toBe(1);
    await expect(started(busy, 'ready', 200)).rejects.toThrow('did not say “ready” within 0.2 s');
  } finally {
    await stop(child);
  }
});

test('only the last part of what a server says is kept', async () => {
  const child = script(`
    for (let line = 0; line < 20000; line += 1) console.log('line ' + line);
    console.log('the end');
  `);
  const output = lastOutput(child);
  await once(child, 'close');
  expect(output()).toHaveLength(keptOutput);
  expect(output()).toMatch(/line 19999\nthe end\n$/);
});

test('a server that does not stop when it is told to is killed, and fails', async () => {
  const child = script(`
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    console.log('ready');
  `);
  await once(child.stdout, 'data');
  await expect(stop(child, 200)).rejects.toThrow('did not stop within 0.2 s');
  expect(child.signalCode).toBe('SIGKILL');
});
