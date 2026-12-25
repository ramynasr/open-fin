import { createServer, type RequestListener, type Server } from 'node:http';
import { type AddressInfo, createServer as createSocketServer, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpClient, isPublicAddress, isPublicHost } from './http.ts';

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

async function serve(listener: RequestListener) {
  const started = createServer(listener);
  server = started;
  await new Promise<void>((resolve) => started.listen(0, '127.0.0.1', resolve));
  return new URL(`http://127.0.0.1:${(started.address() as AddressInfo).port}/accounts`);
}
const get = (url: URL, options = {}) =>
  createHttpClient({ allowLocal: true, ...options })({ method: 'GET', url });

it.each([
  ...['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '169.254.169.254', '100.64.0.1'],
  ...['0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1'],
  ...['::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'nonsense'],
])('takes %s for no public address', (address) => {
  expect(isPublicAddress(address)).toBe(false);
});

it('knows public addresses and names', () => {
  for (const address of ['1.1.1.1', '172.32.0.1', '2606:4700::1111']) {
    expect(isPublicAddress(address)).toBe(true);
  }
  expect(isPublicHost('bridge.example')).toBe(true);
  for (const host of ['localhost', 'nas', 'nas.local', 'a.localhost', 'nas.home.arpa.', '[::1]']) {
    expect(isPublicHost(host), host).toBe(false);
  }
});

describe('the client', () => {
  const refused = (url: string) =>
    expect(createHttpClient()({ method: 'GET', url: new URL(url) })).rejects.toMatchObject({
      code: 'address',
    });

  it('calls https only, and no private address, however it is written', async () => {
    await refused('http://bridge.example/');
    await refused('https://127.0.0.1/');
    await refused('https://2130706433/');
    await refused('https://[::ffff:10.0.0.1]/');
    await refused('https://user:word@bridge.example/');
  });

  it('refuses a name that leads to a private address', async () => {
    // A name like any other to this client, which only looks at where it leads.
    await refused('https://localhost/');
  });

  it('gives the status and the text of an answer', async () => {
    const url = await serve((request, response) => {
      response.statusCode = 402;
      response.end(`${request.method} ${request.headers.authorization}`);
    });
    const headers = { authorization: 'Basic abc' };
    const client = createHttpClient({ allowLocal: true });
    expect(await client({ method: 'GET', url, headers })).toEqual({
      ...{ status: 402, body: 'GET Basic abc' },
    });
  });

  it('follows no redirect', async () => {
    let calls = 0;
    const url = await serve((_, response) => {
      calls += 1;
      response.writeHead(302, { location: '/elsewhere' }).end();
    });
    expect((await get(url)).status).toBe(302);
    expect(calls).toBe(1);
  });

  it('stops at its limits of size and time', async () => {
    const large = await serve((_, response) => response.end('x'.repeat(5000)));
    await expect(get(large, { maxBytes: 4000 })).rejects.toMatchObject({ code: 'too_large' });
    server?.close();
    const slow = await serve((_, response) => void response.write('x'));
    await expect(get(slow, { timeoutMs: 100 })).rejects.toMatchObject({ code: 'timeout' });
  });

  describe('ends in time when a server', () => {
    const headers = (status: string) => `HTTP/1.1 ${status}\r\n`;
    const drip = (socket: Socket, start: string, piece: string) => {
      socket.write(start);
      const timer = setInterval(() => socket.write(piece), 20);
      socket.on('close', () => clearInterval(timer));
    };
    it.each<[string, string, (socket: Socket) => void]>([
      [
        'switches to another protocol',
        'unavailable',
        (socket) =>
          socket.write(
            `${headers('101 Switching Protocols')}Connection: Upgrade\r\nUpgrade: other\r\n\r\n`,
          ),
      ],
      ['hangs up without a word', 'unreachable', (socket) => socket.end()],
      ['says nothing', 'timeout', () => {}],
      [
        'only says that it is busy',
        'timeout',
        (socket) => drip(socket, '', `${headers('102 Processing')}\r\n`),
      ],
      [
        'sends its headers bit by bit',
        'timeout',
        (socket) => drip(socket, headers('200 OK'), 'X-More: 1\r\n'),
      ],
      [
        'sends its text bit by bit',
        'timeout',
        (socket) => drip(socket, `${headers('200 OK')}Content-Length: 100000\r\n\r\n`, 'x'),
      ],
      [
        'hangs up in the middle',
        'unreachable',
        (socket) => socket.end(`${headers('200 OK')}Content-Length: 100\r\n\r\nhalf`),
      ],
    ])('%s (%s)', { timeout: 3000 }, async (_name, code, answer) => {
      const sockets: Socket[] = [];
      const raw = createSocketServer((socket) => {
        sockets.push(socket);
        socket.on('error', () => {});
        socket.once('data', () => answer(socket));
      });
      await new Promise<void>((resolve) => raw.listen(0, '127.0.0.1', resolve));
      const url = new URL(`http://127.0.0.1:${(raw.address() as AddressInfo).port}/accounts`);
      try {
        await expect(get(url, { timeoutMs: 300 })).rejects.toMatchObject({ code });
        await expect.poll(() => sockets.every(({ destroyed }) => destroyed)).toBe(true);
      } finally {
        for (const socket of sockets) socket.destroy();
        raw.close();
      }
    });
  });

  it('says when nobody answers', async () => {
    const url = await serve(() => {});
    server?.close();
    await expect(get(url)).rejects.toMatchObject({ code: 'unreachable' });
  });
});
