import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { eq } from 'drizzle-orm';
import { closeDatabase, type Database, type Db, openDatabase } from '../../db/client.ts';
import { settings } from '../../db/schema/index.ts';
import { fail } from './errors.ts';

const versionKey = 'data.version';
/** How long a replacement waits for work that is under way. */
const patience = 10_000;
const ownerOnly = 0o600;

/** Marks a database as another set of records, so that open pages notice that it took over. */
export function markAsNew(db: Db) {
  const value = randomUUID();
  db.insert(settings)
    .values({ key: versionKey, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}

function versionOf(db: Db): string {
  const value = db.select().from(settings).where(eq(settings.key, versionKey)).get()?.value;
  return typeof value === 'string' ? value : 'first';
}

/**
 * SQLite counts the rows that this connection changed, and notices when another one changed any. Both
 * begin anew with the connection, so each has a name of its own.
 */
function stateReader({ $client }: Database): () => string {
  const id = randomUUID().slice(0, 8);
  const counts = $client
    .prepare<[], string>("select total_changes() || '.' || data_version from pragma_data_version")
    .pluck();
  return () => `${id}.${counts.get()}`;
}

/**
 * The database in use. A restore puts another file in its place while the server runs, so whoever
 * needs the database for longer than one step takes it through `use`, and never keeps it.
 */
export class LiveDatabase {
  /** The file, or `:memory:`, which cannot be replaced. */
  readonly path: string;
  #db: Database;
  #version: string;
  #readState: () => string;
  #inUse = 0;
  #lent = 0;
  #replacement: Promise<void> | null = null;
  #onIdle: (() => void) | null = null;

  constructor(db: Database) {
    this.#db = db;
    this.#version = versionOf(db);
    this.#readState = stateReader(db);
    const { name, memory } = db.$client;
    // Behind a link is the file to replace, not the link.
    this.path = memory ? ':memory:' : realpathSync(name);
  }

  /** Changes when other records take the place of these. */
  get version() {
    return this.#version;
  }

  /** Changes with every change to the records, whoever makes it, also another program. */
  get state() {
    return this.#readState();
  }

  /** To how many it is lent now, and how often it ever was: whether other work ran meanwhile. */
  get lent() {
    return { now: this.#inUse, ever: this.#lent };
  }

  /** Runs `work` on the database, which stays open and in place until the work is done. */
  async use<T>(work: (db: Database) => T | Promise<T>): Promise<T> {
    while (this.#replacement) await this.#replacement;
    this.#inUse += 1;
    this.#lent += 1;
    try {
      return await work(this.#db);
    } finally {
      this.#release();
    }
  }

  /**
   * Puts the database file `next` in place of the current one, which is kept as `keepAs`. Call it
   * from within `use`, once the caller is done with the database itself. Requests that come
   * meanwhile wait. When this fails, the current database is still in place and open. `bringAlong`
   * runs just before `next` takes over, for files that have to be there with it.
   */
  async replaceWith(
    next: string,
    keepAs: string,
    { wait = patience, bringAlong = () => {} }: { wait?: number; bringAlong?: () => void } = {},
  ) {
    if (this.path === ':memory:') fail(409, 'A database in memory cannot be replaced');
    if (this.#replacement) fail(409, 'Another backup is being restored', { code: 'busy' });
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#replacement = promise;
    this.#release();
    try {
      await this.#idle(wait);
      this.#exchange(next, keepAs, bringAlong);
    } finally {
      this.#inUse += 1;
      this.#replacement = null;
      resolve();
    }
  }

  close() {
    closeDatabase(this.#db);
  }

  #release() {
    this.#inUse -= 1;
    if (this.#inUse === 0) this.#onIdle?.();
  }

  async #idle(wait: number) {
    if (this.#inUse === 0) return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.#onIdle = resolve;
    const timer = setTimeout(reject, wait);
    try {
      await promise;
    } catch {
      fail(
        409,
        'Open Fin is still busy with other work. Nothing was replaced; try again shortly.',
        {
          code: 'busy',
        },
      );
    } finally {
      clearTimeout(timer);
      this.#onIdle = null;
    }
  }

  /** Has no `await`, so nothing else of this server runs in between. */
  #exchange(next: string, keepAs: string, bringAlong: () => void) {
    foldSideFiles(this.#db);
    // From here on the file at the path is whole at every moment, also if the server is cut off.
    closeDatabase(this.#db);
    let isKept = false;
    let isReplaced = false;
    try {
      chmodSync(next, ownerOnly);
      mkdirSync(dirname(keepAs), { recursive: true, mode: 0o700 });
      keep(this.path, keepAs);
      isKept = true;
      flush(next);
      bringAlong();
      renameSync(next, this.path);
      isReplaced = true;
      chmodSync(keepAs, ownerOnly);
      flush(dirname(this.path));
      this.#db = openDatabase(this.path);
    } catch (error) {
      if (isReplaced) {
        for (const suffix of ['-wal', '-shm']) rmSync(this.path + suffix, { force: true });
        renameSync(keepAs, this.path);
      } else if (isKept) rmSync(keepAs);
      this.#db = openDatabase(this.path);
      throw error;
    } finally {
      this.#version = versionOf(this.#db);
      this.#readState = stateReader(this.#db);
    }
  }
}

/**
 * Leaves the database in its one main file. SQLite refuses while another program has the database
 * open, and that program would go on writing to the file that is no longer in use.
 */
function foldSideFiles({ $client }: Database) {
  let mode: unknown;
  $client.pragma('busy_timeout = 500');
  try {
    mode = $client.pragma('journal_mode = DELETE', { simple: true });
  } catch {}
  $client.pragma('busy_timeout = 5000');
  if (mode === 'delete') return;
  $client.pragma('journal_mode = WAL');
  fail(409, 'Another program has the database open. Close it, then try again.', { code: 'busy' });
}

/** A second name for the same file costs no space or time. Not every disk can do that. */
function keep(path: string, as: string) {
  try {
    linkSync(path, as);
  } catch {
    copyFileSync(path, as, constants.COPYFILE_EXCL);
    flush(as);
  }
}

/** Waits until it is on the disk, so that a power cut cannot leave a name without its contents. */
function flush(path: string) {
  const file = openSync(path, 'r');
  try {
    fsyncSync(file);
  } catch {
    // Some systems cannot do this for a folder.
  } finally {
    closeSync(file);
  }
}
