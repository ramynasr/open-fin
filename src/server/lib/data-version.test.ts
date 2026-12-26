import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { openDatabase } from '../../db/client.ts';
import { changesHeader } from '../../shared/data.ts';
import { addAccount, addTag, testApp } from './testing.ts';

/** What an answer says about the changes: up to which one it is, and the one that it made. */
async function tell(app: ReturnType<typeof testApp>['app'], path: string, init?: RequestInit) {
  const response = await app.request(path, init);
  return response.headers.get(changesHeader)?.split(' ');
}
const json = (method: string, body: object) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

it('says the same in every answer until something changes, whoever changes it', async () => {
  const { app, db } = testApp();
  const first = await tell(app, '/api/tags');
  expect(first).toHaveLength(1);
  expect(await tell(app, '/api/access/session')).toEqual(first);
  expect(await tell(app, '/api/nope')).toEqual(first);
  // Such as the daily work, or a file from the watched folder.
  addTag(db, 'Cottage');
  const second = await tell(app, '/api/access/session');
  expect(second).toHaveLength(1);
  expect(second).not.toEqual(first);
});

it('tells who made a change which one it was', async () => {
  const { app } = testApp();
  const before = await tell(app, '/api/tags');
  const own = await tell(app, '/api/tags', json('POST', { name: 'Cottage' }));
  const after = await tell(app, '/api/tags');
  expect(own).toEqual([before?.[0], after?.[0]]);
  expect(after).not.toEqual(before);
  // One that is refused changes nothing.
  expect(await tell(app, '/api/tags', json('POST', { name: 'Cottage' }))).toEqual(after);
});

it('claims no change for a request during which there was other work', async () => {
  const { app, db } = testApp();
  const started = Promise.withResolvers<void>();
  const other = Promise.withResolvers<void>();
  app.post('/api/slow', async (c) => {
    addTag(c.var.db, 'Own');
    started.resolve();
    await other.promise;
    return c.body(null, 204);
  });
  const slow = tell(app, '/api/slow', { method: 'POST' });
  await started.promise;
  expect(await tell(app, '/api/tags', json('POST', { name: 'Other' }))).toHaveLength(1);
  other.resolve();
  const said = await slow;
  expect(said).toHaveLength(1);
  addTag(db, 'Later');
  expect(await tell(app, '/api/tags')).not.toEqual(said);
});

it('says nothing of it where nobody has to be signed in', async () => {
  const { app } = testApp();
  const next = 'right words';
  const set = await app.request('/api/access/password', json('PUT', { next }));
  const cookie = set.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  expect(await tell(app, '/api/tags', { headers: { cookie } })).toHaveLength(1);
  for (const path of ['/api/health', '/api/access', '/api/tags']) {
    expect(await tell(app, path), path).toBeUndefined();
  }
  const login = json('POST', { password: 'wrong words' });
  expect(await tell(app, '/api/access/login', login)).toBeUndefined();
});

it('notices what another program writes, and another start of the server', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'openfin-test-'));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'openfin.db');
  const { app, db } = testApp({ db: openDatabase(path) });
  const first = await tell(app, '/api/tags');
  const other = openDatabase(path);
  addAccount(other, { name: 'Wallet' });
  const second = await tell(app, '/api/tags');
  expect(second).not.toEqual(first);
  expect(await tell(app, '/api/tags')).toEqual(second);
  db.$client.close();
  expect(await tell(testApp({ db: other }).app, '/api/tags')).not.toEqual(second);
  other.$client.close();
});
