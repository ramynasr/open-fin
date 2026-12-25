import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { openDatabase } from '../../../db/client.ts';
import { backupType } from '../../../shared/data.ts';
import { createApp } from '../../app.ts';
import { LiveDatabase } from '../../lib/live-db.ts';
import { requester } from '../../lib/testing.ts';

/** The app on a database file in a folder of its own, which is deleted afterwards. */
export function fileApp() {
  const folder = mkdtempSync(join(tmpdir(), 'openfin-test-'));
  const path = join(folder, 'openfin.db');
  const db = openDatabase(path);
  const live = new LiveDatabase(db);
  onTestFinished(() => {
    live.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const app = createApp({ db: live });
  const call = requester(app, '/api/data');
  const upload = (body: BodyInit, type = backupType) =>
    app.request('/api/data/restore', {
      method: 'POST',
      headers: { 'content-type': type },
      body,
      duplex: 'half',
    } as RequestInit);
  const backup = async () =>
    Buffer.from(await (await app.request('/api/data/backup')).arrayBuffer());
  const names = async () => {
    const { accounts } = await (await app.request('/api/reference')).json();
    return accounts.map(({ name }: { name: string }) => name).sort();
  };
  /** What restore left lying about, apart from the database and what it replaced. */
  const leftovers = () =>
    existsSync(`${live.path}.work`) ? readdirSync(`${live.path}.work`) : ([] as string[]);
  return { folder, path: live.path, db, live, app, call, upload, backup, names, leftovers };
}
