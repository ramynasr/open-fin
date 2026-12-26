import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { backupType } from '../../../shared/data.ts';
import { createApp } from '../../app.ts';
import { testApp } from '../../lib/testing.ts';
import { fileApp } from '../data/testing.ts';
import { Attempts, network } from './attempts.ts';
import { accessFile, longestSession, sessionLife } from './store.ts';

const password = 'four plain grey stones';
const other = 'seven tall green trees';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type App = ReturnType<typeof createApp>;

/** A browser: it keeps the cookies that it gets, and sends them along. */
function browser(app: App, extra: Record<string, string> = {}) {
  const cookies = new Map<string, string>();
  let given: string[] = [];
  async function call(method: string, path: string, json?: object) {
    const res = await app.request(`/api${path}`, {
      method,
      headers: {
        ...(json && { 'content-type': 'application/json' }),
        ...(cookies.size > 0 && { cookie: [...cookies].map((pair) => pair.join('=')).join('; ') }),
        ...extra,
      },
      body: json && JSON.stringify(json),
    });
    given = res.headers.getSetCookie();
    for (const line of given) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value && !/max-age=0/i.test(line)) cookies.set(name, value);
      else cookies.delete(name);
    }
    const text = await res.text();
    const isJson = res.headers.get('content-type')?.startsWith('application/json');
    return { status: res.status, headers: res.headers, body: isJson ? JSON.parse(text) : text };
  }
  return { call, cookies, given: () => given };
}

const setPassword = (from: ReturnType<typeof browser>, next = password, current?: string) =>
  from.call('PUT', '/access/password', { current, next });
const signIn = (from: ReturnType<typeof browser>, given = password) =>
  from.call('POST', '/access/login', { password: given });

describe('without a password', () => {
  it('answers everyone', async () => {
    const { call } = browser(testApp().app);
    expect((await call('GET', '/accounts')).status).toBe(200);
    expect((await call('GET', '/access')).body).toEqual({ hasPassword: false, signedIn: true });
    expect((await call('GET', '/access/session')).status).toBe(204);
  });

  it('has nothing to sign in with, and refuses a short one', async () => {
    const visitor = browser(testApp().app);
    expect((await signIn(visitor)).status).toBe(409);
    expect((await setPassword(visitor, 'seven 7')).status).toBe(400);
    expect((await visitor.call('GET', '/access')).body.hasPassword).toBe(false);
  });
});

describe('with a password', () => {
  it('answers nothing but health and the login to a stranger', async () => {
    const { app } = testApp();
    await setPassword(browser(app));
    const stranger = browser(app);
    const paths = new Set(
      app.routes
        .filter(({ method, path }) => method !== 'ALL' && path.startsWith('/api'))
        .map(({ method, path }) => `${method} ${path.replace(/:\w+(\{.*?\})?/g, 'x')}`),
    );
    expect(paths.size).toBeGreaterThan(100);
    const answered: string[] = [];
    for (const route of [...paths, 'GET /api', 'GET /api/nope', 'GET /api/access/']) {
      const [method = '', path = ''] = route.split(' ');
      const { status, body } = await stranger.call(method, path.slice('/api'.length));
      if (status !== 401) answered.push(route);
      else expect(body.error.code).toBe('login_needed');
    }
    expect(answered.sort()).toEqual([
      'GET /api/access',
      'GET /api/health',
      'POST /api/access/login',
    ]);
  });

  it('covers what is outside the API too, apart from the files of the web app and its page', async () => {
    const webRoot = mkdtempSync(join(tmpdir(), 'openfin-web-'));
    onTestFinished(() => rmSync(webRoot, { recursive: true }));
    writeFileSync(join(webRoot, 'index.html'), 'the page');
    writeFileSync(join(webRoot, 'main.js'), 'the script');
    const { app } = testApp({ webRoot });
    // The first two match the page as well, which then answers in their place.
    app.get('/feed', (c) => c.text('records'));
    app.get('/feed/:id', (c) => c.text('records'));
    app.get('/feed.ics', (c) => c.text('records'));
    app.post('/feed', (c) => c.text('records'));
    await setPassword(browser(app));

    const answered: string[] = [];
    const outside = app.routes.filter(({ path }) => !path.startsWith('/api'));
    for (const { method, path } of outside) {
      const [verb, address] = [method === 'ALL' ? 'PUT' : method, path.replace(/[:*]\w*/g, 'x')];
      const res = await app.request(address, { method: verb });
      const text = await res.text();
      expect(text).not.toContain('records');
      if (res.status !== 401) answered.push(`${verb} ${path}: ${text}`);
    }
    expect([...new Set(answered)].sort()).toEqual([
      'GET /*: the page',
      'GET /feed/:id: the page',
      'GET /feed: the page',
    ]);
    expect(await (await app.request('/main.js')).text()).toBe('the script');
  });

  it('gives the browser what it needs to install the app, which it asks for without a cookie', async () => {
    const { app } = testApp({ webRoot: 'src/web/public' });
    await setPassword(browser(app));
    for (const [path, type] of [
      ['/manifest.webmanifest', 'application/manifest+json'],
      ['/icon-192.png', 'image/png'],
      ['/icon-512.png', 'image/png'],
      ['/icon-maskable-512.png', 'image/png'],
      ['/apple-touch-icon.png', 'image/png'],
    ] as const) {
      const { status, headers } = await app.request(path);
      expect([status, headers.get('content-type')], path).toEqual([200, type]);
      expect(headers.get('cache-control'), path).toBe('no-cache');
    }
  });

  it('lets in whoever knows it, until they sign out', async () => {
    const { app } = testApp();
    await setPassword(browser(app));
    const visitor = browser(app);
    expect((await visitor.call('GET', '/access')).body).toEqual({
      hasPassword: true,
      signedIn: false,
    });
    const wrong = await signIn(visitor, other);
    expect([wrong.status, wrong.body.error.code]).toEqual([422, 'wrong_password']);
    expect(visitor.cookies.size).toBe(0);

    expect((await signIn(visitor)).status).toBe(204);
    const accounts = await visitor.call('GET', '/accounts');
    expect(accounts.status).toBe(200);
    expect(accounts.headers.get('cache-control')).toBe('no-store');

    const stolen = new Map(visitor.cookies);
    expect((await visitor.call('POST', '/access/logout')).status).toBe(204);
    expect(visitor.cookies.size).toBe(0);
    for (const [name, value] of stolen) visitor.cookies.set(name, value);
    expect((await visitor.call('GET', '/accounts')).status).toBe(401);
  });

  it('gives a cookie that no script and no other site can use', async () => {
    const { app } = testApp();
    const plain = browser(app);
    await setPassword(plain);
    expect(plain.given()).toEqual([
      expect.stringMatching(
        /^openfin_[0-9a-f]{8}=[\w-]{43}; Max-Age=2592000; Path=\/api; HttpOnly; SameSite=Strict$/,
      ),
    ]);
    const overHttps: Record<string, string>[] = [
      { 'x-forwarded-proto': 'https' },
      { origin: 'https://localhost', host: 'localhost' },
    ];
    for (const headers of overHttps) {
      const secure = browser(app, headers);
      await signIn(secure);
      expect(secure.given()).toEqual([
        expect.stringMatching(/^__Secure-openfin_.*; HttpOnly; Secure; SameSite=Strict$/),
      ]);
      expect((await secure.call('GET', '/accounts')).status).toBe(200);
    }
  });

  it('keeps the cookie to HTTPS when its time is extended, also when the proxy does not say so', async () => {
    const { app } = testApp();
    await setPassword(browser(app));
    const signedIn = browser(app, { origin: 'https://localhost', host: 'localhost' });
    await signIn(signedIn);
    // A browser sends no `Origin` along when it only reads.
    const reading = browser(app);
    for (const [name, value] of signedIn.cookies) reading.cookies.set(name, value);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + sessionLife / 2 });
    expect((await reading.call('GET', '/accounts')).status).toBe(200);
    expect(reading.given()).toEqual([
      expect.stringMatching(/^__Secure-openfin_.*; HttpOnly; Secure; SameSite=Strict$/),
    ]);
  });

  it('asks for the current one to change it, and signs out the others', async () => {
    const { app } = testApp();
    const [owner, elsewhere] = [browser(app), browser(app)];
    await setPassword(owner);
    await signIn(elsewhere);
    expect((await setPassword(owner, other)).status).toBe(422);
    expect((await setPassword(owner, other, other)).status).toBe(422);
    expect((await elsewhere.call('GET', '/accounts')).status).toBe(200);

    expect((await setPassword(owner, other, password)).status).toBe(204);
    expect((await owner.call('GET', '/accounts')).status).toBe(200);
    expect((await elsewhere.call('GET', '/accounts')).status).toBe(401);
    expect((await signIn(elsewhere)).status).toBe(422);
    expect((await signIn(elsewhere, other)).status).toBe(204);
  });

  it('asks for the current one to take it away', async () => {
    const { app } = testApp();
    const owner = browser(app);
    await setPassword(owner);
    const remove = (current: string) => owner.call('POST', '/access/password/remove', { current });
    expect((await remove(other)).status).toBe(422);
    expect((await browser(app).call('GET', '/accounts')).status).toBe(401);
    expect((await remove(password)).status).toBe(204);
    expect((await browser(app).call('GET', '/accounts')).status).toBe(200);
  });

  it('keeps only one of two first passwords that are set at once', async () => {
    const { app } = testApp();
    const answers = await Promise.all([
      setPassword(browser(app), password),
      setPassword(browser(app), other),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([204, 409]);
    expect((await signIn(browser(app))).status).toBe(204);
  });

  it('takes the same letters in either form', async () => {
    const { app } = testApp();
    await setPassword(browser(app), 'cafe\u0301 au lait');
    expect((await signIn(browser(app), 'caf\u00e9 au lait')).status).toBe(204);
  });

  it('makes a stranger wait after five wrong ones, also when sent at once', async () => {
    const { app } = testApp();
    const owner = browser(app);
    await setPassword(owner);
    const answers = await Promise.all(Array.from({ length: 8 }, () => signIn(browser(app), other)));
    expect(answers.map(({ status }) => status).sort()).toEqual([
      422, 422, 422, 422, 422, 429, 429, 429,
    ]);
    // The right one has to wait as well, or the answer would tell which one it is.
    const refused = await signIn(browser(app));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(refused.body.error.message).toMatch(/^Too many wrong passwords\. Try again in \d+ sec/);
    expect((await owner.call('GET', '/accounts')).status).toBe(200);
  });

  it('says so in the answer that starts a wait, and how long it still is in those after', async () => {
    const { app } = testApp();
    await setPassword(browser(app));
    const stranger = browser(app);
    for (let count = 1; count < 5; count += 1) {
      const { headers, body } = await signIn(stranger, other);
      expect(headers.get('retry-after')).toBeNull();
      expect(body.error).toEqual({ code: 'wrong_password', message: 'That is not the password' });
    }
    const fifth = await signIn(stranger, other);
    const { waitSeconds } = fifth.body.error.details;
    // From when the attempt began, and looking at a password takes a moment.
    expect(waitSeconds).toBeGreaterThan(20);
    expect(waitSeconds).toBeLessThanOrEqual(30);
    expect([fifth.status, fifth.headers.get('retry-after')]).toEqual([422, `${waitSeconds}`]);
    expect(fifth.body.error).toMatchObject({
      code: 'wrong_password',
      message: `That is not the password. Try again in ${waitSeconds} seconds.`,
    });
    const refused = await signIn(stranger);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe(String(refused.body.error.details.waitSeconds));
  });

  it('forgets a browser after 30 days, unless it is used', async () => {
    const { app } = testApp();
    const [used, left] = [browser(app), browser(app)];
    await setPassword(used);
    await signIn(left);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + sessionLife / 2 });
    expect((await used.call('GET', '/accounts')).status).toBe(200);
    expect(used.given()).toEqual([expect.stringContaining('Max-Age=2592000')]);
    await used.call('GET', '/accounts');
    expect(used.given()).toEqual([]);
    vi.setSystemTime(Date.now() + sessionLife / 2 + 60_000);
    expect((await used.call('GET', '/accounts')).status).toBe(200);
    expect((await left.call('GET', '/accounts')).status).toBe(401);
  });

  it('asks for it again after 90 days, however much a browser is used', async () => {
    const { app } = testApp();
    const visitor = browser(app);
    await setPassword(visitor);
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    for (let time = 0; time < longestSession; time += sessionLife / 2) {
      vi.setSystemTime(start + time);
      expect((await visitor.call('GET', '/accounts')).status).toBe(200);
    }
    vi.setSystemTime(start + longestSession);
    expect((await visitor.call('GET', '/accounts')).status).toBe(401);
    expect((await signIn(visitor)).status).toBe(204);
    expect((await visitor.call('GET', '/accounts')).status).toBe(200);
  });

  it('writes nothing about it in a log or an answer', async () => {
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const { app } = testApp();
    const owner = browser(app);
    const answers = [
      await setPassword(owner),
      await signIn(owner, other),
      await owner.call('PUT', '/access/password', { current: password, next: [other] }),
      await owner.call('POST', '/access/login', { password: { [password]: 1 } }),
      await owner.call('POST', '/access/login', { password: 'x'.repeat(20_000) }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([204, 422, 400, 400, 413]);
    const said = JSON.stringify([answers, logged.map(({ mock }) => mock.calls)]);
    expect(said).not.toContain(password);
    expect(said).not.toContain(other);
    expect(logged.every(({ mock }) => mock.calls.length === 0)).toBe(true);
  });
});

describe('the file beside the database', () => {
  it('holds neither the password nor a token, for the owner only', async () => {
    const { app, path } = fileApp();
    const owner = browser(app);
    await setPassword(owner);
    const file = accessFile(path);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain(password);
    for (const token of owner.cookies.values()) expect(text).not.toContain(token);
    expect(JSON.parse(text).password).toMatchObject({ algorithm: 'scrypt', n: 131072, r: 8, p: 1 });
  });

  it('is for the owner only again after a start, when it was open to all', async () => {
    const { app, path, db } = fileApp();
    await setPassword(browser(app));
    chmodSync(accessFile(path), 0o644);
    createApp({ db });
    expect(statSync(accessFile(path)).mode & 0o777).toBe(0o600);
  });

  it('is not part of a backup, and stays through a restore', async () => {
    const { app } = fileApp();
    const owner = browser(app);
    const before = Buffer.from(await (await app.request('/api/data/backup')).arrayBuffer());
    await setPassword(owner);
    const cookie = [...owner.cookies].map((pair) => pair.join('=')).join('; ');
    const restore = (headers: Record<string, string>) =>
      app.request('/api/data/restore', {
        method: 'POST',
        headers: { 'content-type': backupType, ...headers },
        body: before,
      });
    expect((await restore({})).status).toBe(401);
    expect((await restore({ cookie })).status).toBe(201);
    expect((await owner.call('GET', '/accounts')).status).toBe(200);
    expect((await browser(app).call('GET', '/accounts')).status).toBe(401);
  });

  it('keeps everyone out when it is damaged', async () => {
    const { app, path } = fileApp();
    const owner = browser(app);
    await setPassword(owner);
    writeFileSync(accessFile(path), '{"version":1,"password":');
    const { status, body } = await owner.call('GET', '/accounts');
    expect([status, body.error.code]).toEqual([503, 'password_unreadable']);
    expect((await signIn(owner)).status).toBe(503);
    expect((await setPassword(owner, other)).status).toBe(503);
  });

  it('goes with the command, while the server runs', async () => {
    const { app, path } = fileApp();
    await setPassword(browser(app));
    const reset = () =>
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../../reset-password.ts', import.meta.url))],
        { env: { ...process.env, OPENFIN_DB: path }, encoding: 'utf8' },
      );
    expect((await browser(app).call('GET', '/accounts')).status).toBe(401);
    expect(reset()).toContain('is gone');
    expect(existsSync(accessFile(path))).toBe(false);
    expect((await browser(app).call('GET', '/accounts')).status).toBe(200);
    expect(reset()).toContain('There is no password');
  });
});

describe('attempts', () => {
  const minute = 60_000;

  it('wait longer each time, up to 15 minutes, and begin again after the right one', () => {
    let now = 0;
    const attempts = new Attempts(() => now);
    const from = '192.0.2.1';
    for (let count = 0; count < 5; count += 1) expect(attempts.begin(from)).toBe(0);
    for (const wait of [0.5, 1, 2, 4, 8, 15, 15]) {
      expect(attempts.begin(from)).toBe(wait * minute);
      now += wait * minute;
      expect(attempts.begin(from)).toBe(0);
    }
    now += 15 * minute;
    expect(attempts.begin('192.0.2.2')).toBe(0);
    expect(attempts.begin('192.0.2.1')).toBe(0);
    attempts.succeed('192.0.2.1');
    expect(attempts.begin('192.0.2.1')).toBe(0);
    expect(attempts.begin('192.0.2.1')).toBe(0);
  });

  it('can be asked about without counting as one', () => {
    let now = 0;
    const attempts = new Attempts(() => now);
    const from = '192.0.2.1';
    for (let count = 0; count < 5; count += 1) {
      expect(attempts.waitFor(from)).toBe(0);
      attempts.begin(from);
    }
    expect(attempts.waitFor(from)).toBe(minute / 2);
    expect(attempts.waitFor('192.0.2.2')).toBe(0);
    now += minute / 2;
    expect(attempts.waitFor(from)).toBe(0);
    expect(attempts.begin(from)).toBe(0);
  });

  it('are at most 100 an hour from all addresses together', () => {
    let now = 0;
    const attempts = new Attempts(() => now);
    for (let index = 0; index < 100; index += 1) {
      expect(attempts.begin(`192.0.2.${index}`)).toBe(0);
    }
    expect(attempts.waitFor('198.51.100.1')).toBe(60 * minute);
    expect(attempts.begin('198.51.100.1')).toBe(60 * minute);
    now += 60 * minute;
    expect(attempts.begin('198.51.100.1')).toBe(0);
  });

  it.each([
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:DB8:1::6', '2001:db8:1:0'],
    ['::1', '0:0:0:0'],
    ['fe80::1%en0', 'fe80::1'],
    ['unknown', 'unknown'],
  ])('take %s for %s', (address, key) => expect(network(address)).toBe(key));
});
