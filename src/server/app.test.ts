import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { HTTPException } from 'hono/http-exception';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { accounts } from '../db/schema/index.ts';
import { today, todayHeader } from '../shared/dates.ts';
import { features } from '../shared/features.ts';
import { fail } from './lib/errors.ts';
import { addAccount, testApp } from './lib/testing.ts';
import { validate } from './lib/validate.ts';

it('mounts exactly the features that the web app can name', () => {
  // From the source, because a router without endpoints leaves no trace in the app.
  const source = readFileSync(new URL('./app.ts', import.meta.url), 'utf8');
  const mounted = [...source.matchAll(/\.route\('\/([\w-]+)', \w+Routes\)/g)].map(
    ([, name]) => name,
  );
  expect(mounted).toEqual([...features]);
});

describe('API', () => {
  const { app } = testApp();

  it('reports health', async () => {
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('answers an unknown endpoint with the shared error shape', async () => {
    const res = await app.request('/api/nope');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'No endpoint at GET /api/nope' },
    });
  });

  it.each(['/api/health', '/api/nope', '/api/accounts/nope', '/api/transactions/export'])(
    'says in every answer what day it is here: %s',
    async (path) => {
      const before = today();
      const { headers } = await app.request(path);
      expect([before, today()]).toContain(headers.get(todayHeader));
    },
  );

  it('hides the details of an unexpected failure', async () => {
    const failing = testApp().app;
    failing.get('/api/boom', () => {
      throw new Error('secret path /home/me');
    });
    const res = await failing.request('/api/boom');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
  });
});

it('hands every handler the database', async () => {
  const { app, db } = testApp();
  addAccount(db, { name: 'Wallet' });
  app.get('/api/names', (c) => c.json(c.var.db.select().from(accounts).all()));
  expect(await (await app.request('/api/names')).json()).toMatchObject([{ name: 'Wallet' }]);
});

it('refuses a body that does not say it is JSON, where every field can be left out', async () => {
  const { app } = testApp();
  const optional = z.object({ name: z.string().optional() });
  app.patch('/api/note', validate('json', optional), (c) => c.json(c.req.valid('json')));
  const send = (init: RequestInit) => app.request('/api/note', { method: 'PATCH', ...init });
  const body = JSON.stringify({ name: 'Wallet' });
  const typed = (type: string) => ({ headers: { 'content-type': type } });
  for (const init of [{ body }, { body, ...typed('text/plain') }, {}]) {
    const res = await send(init);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: { code: 'bad_request', message: 'Send the values as JSON, as application/json' },
    });
  }
  for (const type of ['application/json', 'application/json; charset=utf-8']) {
    expect(await (await send({ body, ...typed(type) })).json()).toEqual({ name: 'Wallet' });
  }
});

describe('errors raised by a feature', () => {
  const { app } = testApp();
  app.get('/api/conflict', () => {
    throw new HTTPException(409, { message: 'That name is taken' });
  });
  app.post('/api/echo', validate('json', z.object({ name: z.string() })), (c) =>
    c.json(c.req.valid('json')),
  );
  app.get('/api/locked', () =>
    fail(422, 'That category is in use', { code: 'category_in_use', details: { count: 3 } }),
  );
  app.get('/api/gone', () => fail(404, 'No such account'));
  const post = (body: string) =>
    app.request('/api/echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });

  it('keep their own status', async () => {
    const res = await app.request('/api/conflict');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: { code: 'conflict', message: 'That name is taken' },
    });
  });

  it('can carry a code and details for the web app to act on', async () => {
    const res = await app.request('/api/locked');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: {
        code: 'category_in_use',
        message: 'That category is in use',
        details: { count: 3 },
      },
    });
  });

  it('take their code from the status when none is given', async () => {
    const res = await app.request('/api/gone');
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'No such account' } });
  });

  it('list what failed validation', async () => {
    const res = await post('{"name":5}');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: 'validation', details: [{ path: ['name'] }] },
    });
  });

  it('report a malformed body', async () => {
    const res = await post('{');
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request' } });
  });

  it('let a valid body through', async () => {
    expect(await (await post('{"name":"trip"}')).json()).toEqual({ name: 'trip' });
  });
});

describe('requests from other sites', () => {
  const { app } = testApp({ allowedHosts: ['fin.home.example', '::1'] });
  app.post('/api/things', (c) => c.json({ saved: true }));
  const statusFor = async (headers: Record<string, string>, method = 'GET', path = '/api/health') =>
    (await app.request(path, { method, headers })).status;

  it.each([
    'localhost:8787',
    '127.0.0.1:8787',
    '[::1]:8787',
    'fin.home.example',
    'FIN.home.example',
  ])('answers to the host %s', async (host) => expect(await statusFor({ host })).toBe(200));

  it.each(['evil.example', 'localhost.evil.example', 'evil.example:8787', 'not a host'])(
    'refuses the host %s',
    async (host) => expect(await statusFor({ host })).toBe(403),
  );

  it('says how to allow a refused host', async () => {
    const res = await app.request('/api/health', { headers: { host: 'nas.local' } });
    expect((await res.json()).error).toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('OPENFIN_ALLOWED_HOSTS'),
    });
  });

  it('refuses a form posted by another site', async () => {
    const form = { 'content-type': 'application/x-www-form-urlencoded', host: 'localhost' };
    const send = (extra: Record<string, string>) =>
      statusFor({ ...form, ...extra }, 'POST', '/api/things');
    expect(await send({ origin: 'https://evil.example' })).toBe(403);
    expect(await send({ origin: 'http://localhost:3000', 'sec-fetch-site': 'same-site' })).toBe(
      403,
    );
    expect(await send({ origin: 'http://localhost' })).toBe(200);
    expect(await send({ 'sec-fetch-site': 'same-origin' })).toBe(200);
  });

  it('refuses a change from another site, whatever it carries', async () => {
    const send = (extra: Record<string, string>, method = 'POST') =>
      statusFor({ host: 'fin.home.example', ...extra }, method, '/api/things');
    const json = { 'content-type': 'application/json' };
    expect(await send({ ...json, origin: 'https://evil.example' })).toBe(403);
    expect(await send({ origin: 'null' })).toBe(403);
    expect(await send({ origin: 'https://evil.example' }, 'DELETE')).toBe(403);
    expect(await send({ origin: 'http://fin.home.example:3000' })).toBe(403);
    expect(await send({ ...json, 'sec-fetch-site': 'cross-site' })).toBe(403);
    // Behind a proxy the browser uses HTTPS, and this server does not.
    expect(await send({ ...json, origin: 'https://fin.home.example' })).toBe(200);
  });

  it('accepts a change from a script, which sends no browser headers', async () => {
    expect(await statusFor({}, 'POST', '/api/things')).toBe(200);
  });
});

describe('built web app', () => {
  let webRoot: string;
  const script = 'const words = ["one", "two"];\n'.repeat(200);

  beforeAll(() => {
    webRoot = mkdtempSync(join(tmpdir(), 'openfin-web-'));
    writeFileSync(
      join(webRoot, 'index.html'),
      '<title>Open Fin</title><script>one()</script><script type="module" src="/main.js"></script>',
    );
    writeFileSync(join(webRoot, 'main.js'), 'export {}');
    mkdirSync(join(webRoot, 'assets'));
    writeFileSync(join(webRoot, 'assets/index-abc.js'), script);
  });
  afterAll(() => rmSync(webRoot, { recursive: true }));

  it('serves files from the web root', async () => {
    const res = await testApp({ webRoot }).app.request('/main.js');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('export {}');
  });

  it('falls back to index.html for client-side routes', async () => {
    const res = await testApp({ webRoot }).app.request('/settings/tags');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Open Fin');
  });

  it('does not answer an unknown API path or a missing file with the page', async () => {
    const { app } = testApp({ webRoot });
    expect((await app.request('/api')).status).toBe(404);
    expect((await app.request('/api/nope')).status).toBe(404);
    expect((await app.request('/assets/gone.js')).status).toBe(404);
  });

  it('has the browser keep a file with a hash in its name, and ask about any other', async () => {
    const { app } = testApp({ webRoot });
    const kept = async (path: string) => (await app.request(path)).headers.get('cache-control');
    expect(await kept('/assets/index-abc.js')).toBe('public, max-age=31536000, immutable');
    for (const path of ['/', '/index.html', '/settings/tags', '/main.js']) {
      expect(await kept(path), path).toBe('no-cache');
    }
    expect(await kept('/assets/gone.js')).toBeNull();
  });

  it.each(['/', '/settings/tags', '/assets/index-abc.js'])(
    'does not send what the browser has already: %s',
    async (path) => {
      const { app } = testApp({ webRoot });
      const first = await app.request(path);
      const tag = first.headers.get('etag') ?? '';
      const time = first.headers.get('last-modified') ?? '';
      const statusWith = async (headers: Record<string, string>) => {
        const res = await app.request(path, { headers });
        expect(res.headers.get('cache-control')).toBe(first.headers.get('cache-control'));
        expect((await res.text()) === '').toBe(res.status === 304);
        return res.status;
      };
      expect(await statusWith({ 'if-none-match': tag })).toBe(304);
      expect(await statusWith({ 'if-modified-since': time })).toBe(304);
      expect(await statusWith({ 'if-none-match': '"other"' })).toBe(200);
      // The tag is of the content, and decides when both are sent.
      expect(await statusWith({ 'if-none-match': '"other"', 'if-modified-since': time })).toBe(200);
      const before = new Date(Date.parse(time) - 60_000).toUTCString();
      expect(await statusWith({ 'if-modified-since': before })).toBe(200);
    },
  );

  it('sends part of a file without a tag that would stand for all of it', async () => {
    const res = await testApp({ webRoot }).app.request('/assets/index-abc.js', {
      headers: { range: 'bytes=0-4', 'accept-encoding': 'gzip' },
    });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('const');
    expect(res.headers.get('etag')).toBeNull();
  });

  it('compresses a script, which is still known by its tag', async () => {
    const { app } = testApp({ webRoot });
    const headers = { 'accept-encoding': 'gzip, br' };
    const res = await app.request('/assets/index-abc.js', { headers });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(res.headers.get('vary')).toBe('Accept-Encoding');
    expect(res.headers.get('content-length')).toBeNull();
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBeLessThan(script.length / 5);
    expect(gunzipSync(body).toString()).toBe(script);
    const again = await app.request('/assets/index-abc.js', {
      headers: { ...headers, 'if-none-match': res.headers.get('etag') ?? '' },
    });
    expect(again.status).toBe(304);
  });

  it('lets the page run the script within it, and none that is put there', async () => {
    const res = await testApp({ webRoot }).app.request('/');
    const policy = res.headers.get('content-security-policy') ?? '';
    const hash = createHash('sha256').update('one()').digest('base64');
    expect(policy).toContain(`script-src 'self' 'sha256-${hash}';`);
    expect(policy).toContain("frame-ancestors 'none'");
  });
});

describe('compression', () => {
  const { app } = testApp();
  const long = { text: 'groceries '.repeat(500) };
  app.get('/api/long', (c) => c.json(long));
  app.get('/api/file', (c) =>
    c.body(JSON.stringify(long), 200, {
      'content-type': 'application/json',
      'content-disposition': 'attachment; filename="long.json"',
    }),
  );
  const ask = (path: string, headers = {}) => app.request(path, { headers });

  it('is for the answers of the API, if the browser can read it', async () => {
    const res = await ask('/api/long', { 'accept-encoding': 'gzip' });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    const text = gunzipSync(Buffer.from(await res.arrayBuffer())).toString();
    expect(JSON.parse(text)).toEqual(long);
    const plain = await ask('/api/long');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await plain.json()).toEqual(long);
  });

  it('leaves a file that is saved as it is', async () => {
    const res = await ask('/api/file', { 'accept-encoding': 'gzip' });
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.json()).toEqual(long);
  });
});

it.each([
  ['an answer', '/api/health', {}, 200],
  ['an unknown endpoint', '/api/nope', {}, 404],
  ['a refused host', '/api/health', { host: 'evil.example' }, 403],
])(
  'sends %s with what keeps other sites out, and nothing to keep',
  async (_, path, sent, status) => {
    const res = await testApp().app.request(path, { headers: new Headers(sent) });
    expect(res.status).toBe(status);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-security-policy': expect.stringContaining("frame-ancestors 'none'"),
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': 'no-store',
    });
  },
);

it('leaves the policy and the caching of an answer that names its own', async () => {
  const { app } = testApp();
  const own = { 'content-security-policy': 'sandbox', 'cache-control': 'private' };
  app.get('/api/own', (c) => c.body('x', 200, own));
  expect(Object.fromEntries((await app.request('/api/own')).headers)).toMatchObject(own);
});
