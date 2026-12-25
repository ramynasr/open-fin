import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';

describe('API', () => {
  const app = createApp();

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

  it('hides the details of an unexpected failure', async () => {
    const failing = createApp();
    failing.get('/api/boom', () => {
      throw new Error('secret path /home/me');
    });
    const res = await failing.request('/api/boom');
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain('secret');
  });
});

describe('built web app', () => {
  let webRoot: string;

  beforeAll(() => {
    webRoot = mkdtempSync(join(tmpdir(), 'openfin-web-'));
    writeFileSync(join(webRoot, 'index.html'), '<title>Open Fin</title>');
    writeFileSync(join(webRoot, 'main.js'), 'export {}');
  });
  afterAll(() => rmSync(webRoot, { recursive: true }));

  it('serves files from the web root', async () => {
    const res = await createApp({ webRoot }).request('/main.js');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('export {}');
  });

  it('falls back to index.html for client-side routes', async () => {
    const res = await createApp({ webRoot }).request('/settings/tags');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Open Fin');
  });

  it('does not answer an unknown API path or a missing file with the page', async () => {
    const app = createApp({ webRoot });
    expect((await app.request('/api/nope')).status).toBe(404);
    expect((await app.request('/assets/gone.js')).status).toBe(404);
  });
});
