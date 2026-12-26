import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join, normalize, parse } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  accountBalanceAnchors as anchors,
  importBatches,
  settings,
} from '../../../db/schema/index.ts';
import {
  doneFolder,
  type FolderFileState,
  type ImportBalance,
  type ImportFolder,
  type ImportFolderStatus,
  type ImportPreview,
  type ImportRoute,
  importFolder,
  maxOwnFileBytes,
} from '../../../shared/imports.ts';
import { fail } from '../../lib/errors.ts';
import { checkNotices } from '../../lib/notices.ts';
import { type BatchChanges, commitBatch } from './commit.ts';
import { maskNumbers, routeKey } from './keys.ts';
import {
  createFromFile,
  discard,
  findBatch,
  findPreview,
  tooLargeText,
  viewPreview,
} from './service.ts';

/*
 * Reads new files from a folder that the owner chose, as if they had uploaded them. It looks every
 * few seconds rather than wait to be told, because a network drive tells nothing. All it knows is in
 * the database, so a restart changes nothing.
 */

const lookEvery = 5000;
/** A file is whole when nothing about it changed for this long. Less than the time between looks. */
const settledAfter = 4000;
/** What may pass by itself, such as a drive that is away, is told once it has lasted this long. */
const lastsFrom = 10 * 60_000;
/** More than this many files are not what this folder is for. */
export const maxFolderFiles = 500;
const extensions = ['.csv', '.ofx', '.qfx'];

const folderKey = 'imports.folder';
const filesKey = 'imports.folderFiles';

/** What is known about a file of the folder. */
interface Seen {
  /** Stands for its name, which can have the number of an account in it. */
  id: string;
  /** Its name as it can be shown. */
  name: string;
  size: number;
  modified: number;
  /** Since when it is like this. Null once it was read. */
  since: number | null;
  batchId: string | null;
  /** When that import last changed, as far as the folder had to do with it. */
  batchAt: string | null;
  /** The import is not of this file but of one just like it. */
  isCopy: boolean;
  /** Why it could not be read. */
  problem: string | null;
  /** The problem does not pass by itself, so the owner has to know. */
  isLasting?: boolean;
  isStuck: boolean;
}
interface Known {
  path: string;
  error: string | null;
  /** When the folder could first not be read, as long as that is so. */
  fault?: { since: number; isLasting: boolean };
  files: Seen[];
  /** Files that were read and are not there now. A drive can be empty for a moment. */
  gone?: Seen[];
  changedAt: string | null;
}
/** A file as it is on the disk. */
interface Found extends Pick<Seen, 'id' | 'size' | 'modified'> {
  fileName: string;
}

const readSetting = (db: Db, key: string) =>
  db.select().from(settings).where(eq(settings.key, key)).get()?.value;

function writeSetting(db: Db, key: string, value: unknown) {
  const isTheSame = JSON.stringify(readSetting(db, key)) === JSON.stringify(value);
  if (isTheSame) return;
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}

const noFolder: ImportFolder = { path: null, autoSave: false, moveDone: false };
/** Stopping ends what the owner chose too, so that the next folder starts afresh. */
const withoutChoices = (folder: ImportFolder) => (folder.path === null ? noFolder : folder);

function readFolder(db: Db): ImportFolder {
  const { data } = importFolder.safeParse(readSetting(db, folderKey));
  return data ? withoutChoices(data) : noFolder;
}

function readKnown(db: Db, path: string): Known {
  const known = readSetting(db, filesKey) as Known | undefined;
  return known?.path === path ? known : { path, error: null, files: [], changedAt: null };
}

export function viewFolder(db: Db): ImportFolderStatus {
  const folder = readFolder(db);
  const { error, files, changedAt } = readKnown(db, folder.path ?? '');
  const shown = files.flatMap((file) => {
    const [state, message] = describe(db, file) ?? [];
    return state ? [{ name: file.name, state, message: message ?? null }] : [];
  });
  return { ...folder, error, files: shown, changedAt };
}

/** What the owner has to do something about, in so far as it does not pass by itself. */
export function readFolderNeeds(db: Db) {
  const { path } = readFolder(db);
  const { error, fault, files } = readKnown(db, path ?? '');
  const batches = db
    .select({ id: importBatches.id, fileHash: importBatches.fileHash })
    .from(importBatches)
    .where(eq(importBatches.status, 'preview'))
    .all();
  const waits = new Map(batches.map((batch) => [batch.id, batch]));
  return {
    fault: error && fault?.isLasting ? { text: error, since: fault.since } : null,
    unread: files.filter(({ problem, isLasting }) => problem && isLasting),
    // A copy of a file that waits is not another one.
    waiting: files.flatMap(({ name, since, isCopy, batchId }) => {
      const batch = since === null && !isCopy && waits.get(batchId ?? '');
      return batch ? [{ name, ...batch }] : [];
    }),
  };
}

/** Null when the list of imports says all there is to say. */
function describe(db: Db, file: Seen): [FolderFileState, string?] | null {
  if (file.problem) return ['failed', file.problem];
  if (file.since !== null) return ['new'];
  if (file.isStuck) return ['stuck', 'It is imported, but could not be moved.'];
  if (!file.isCopy) return null;
  const status = statusOf(db, file);
  if (status === 'committed') return ['copy', 'It is already imported.'];
  return status === 'preview' ? ['copy', 'The same file is already waiting for you.'] : null;
}

const findOwn = (db: Db, { batchId }: Pick<Seen, 'batchId'>) =>
  db
    .select({ status: importBatches.status, updatedAt: importBatches.updatedAt })
    .from(importBatches)
    .where(eq(importBatches.id, batchId ?? ''))
    .get();
const statusOf = (db: Db, file: Pick<Seen, 'batchId'>) => findOwn(db, file)?.status;

/** Changes what the folder is and does. One that was chosen before may be gone for now. */
export async function saveFolder(db: Db, { path: written, ...choices }: ImportFolder) {
  const path = written && normalize(written.replace(/^~(?=$|[/\\])/, homedir()));
  if (path && path !== readFolder(db).path) {
    if (!isAbsolute(path)) {
      fail(422, 'Enter the whole path of the folder, from the start of the disk', {
        code: 'no_folder',
      });
    }
    const problem = await findProblem(db, path);
    if (problem) fail(422, problem, { code: 'no_folder' });
  }
  writeSetting(db, folderKey, withoutChoices({ path, ...choices }));
}

async function findProblem(db: Db, path: string): Promise<string | null> {
  try {
    await listFiles(path);
    return (await holdsOwnData(db, path))
      ? 'Open Fin keeps its own data in this folder. Use one that is only for statements.'
      : null;
  } catch (error) {
    return folderProblem(error);
  }
}

/** Whether the database is in this folder, whatever way its path is written. */
async function holdsOwnData(db: Db, path: string): Promise<boolean> {
  const { file } = db.get<{ file: string }>(sql`pragma database_list`);
  if (!file) return false;
  const [chosen, own] = await Promise.all(
    [path, dirname(file)].map((folder) => stat(folder, { bigint: true })),
  );
  return chosen?.dev === own?.dev && chosen?.ino === own?.ino;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

function folderProblem(error: unknown): string {
  const code = codeOf(error);
  if (error instanceof TooMany) return error.message;
  if (code === 'ENOENT') return 'There is no folder at this path.';
  if (code === 'ENOTDIR') return 'This is not a folder.';
  if (code === 'EACCES' || code === 'EPERM') return 'Open Fin is not allowed to open this folder.';
  return `The folder cannot be opened${code && ` (${code})`}.`;
}

class TooMany extends Error {
  override message =
    `There are more than ${maxFolderFiles} files here. Use a folder that is only for this.`;
}

/** The statements in the folder itself, the oldest first. Links are not followed. */
async function listFiles(path: string): Promise<Found[]> {
  const isStatement = (name: string) =>
    !name.startsWith('.') && extensions.includes(extname(name).toLowerCase());
  const names = (await readdir(path)).filter(isStatement);
  if (names.length > maxFolderFiles) throw new TooMany();
  const found = await Promise.all(
    names.map(async (fileName): Promise<Found[]> => {
      // It can be gone by now.
      const stats = await lstat(join(path, fileName)).catch(() => null);
      if (!stats?.isFile()) return [];
      const id = createHash('sha256').update(fileName).digest('hex');
      return [{ id, fileName, size: stats.size, modified: stats.mtimeMs }];
    }),
  );
  return found
    .flat()
    .sort((a, b) => a.modified - b.modified || a.fileName.localeCompare(b.fileName));
}

const isAsBefore = (
  file: Pick<Seen, 'size' | 'modified'>,
  stats: Pick<Stats, 'size' | 'mtimeMs'>,
) => file.size === stats.size && file.modified === stats.mtimeMs;

/**
 * Looks at the folder once. A file that did not change since the last look is read and kept as a
 * preview. `now` is only compared with earlier ones.
 */
export async function scanFolder(db: Db, now = Date.now()) {
  const known = () => JSON.stringify(readSetting(db, filesKey));
  const before = known();
  await readNewFiles(db, now);
  if (known() !== before) checkNotices(db, { only: ['import_folder'] });
}

async function readNewFiles(db: Db, now: number) {
  const { path } = readFolder(db);
  if (!path) return;
  const known = readKnown(db, path);
  /** Notes what is known by now, unless the owner has chosen another folder in the meantime. */
  const keep = () => {
    const isStill = readFolder(db).path === path;
    if (isStill) writeSetting(db, filesKey, known);
    return isStill;
  };

  let found: Found[];
  try {
    found = await listFiles(path);
  } catch (error) {
    // The files stay known: a drive can come back.
    known.error = folderProblem(error);
    const since = known.fault?.since ?? now;
    known.fault = { since, isLasting: now - since >= lastsFrom };
    keep();
    return;
  }
  known.error = null;
  delete known.fault;
  const before = new Map(known.files.map((file) => [file.id, file]));
  const gone = new Map(known.gone?.map((file) => [file.id, file]));
  // A backup leaves out the text of what waits, so after a restore those files are read again.
  const lost = new Set(
    db
      .select({ id: importBatches.id })
      .from(importBatches)
      .where(eq(importBatches.status, 'failed'))
      .all()
      .map(({ id }) => id),
  );
  known.files = found.map((file) => {
    const own = gone.get(file.id);
    // One that comes back as it was is no new file. Any other one only has the same name.
    const isBack = own?.size === file.size && own.modified === file.modified;
    const last = before.get(file.id) ?? (isBack ? own : undefined);
    const isLost = last?.since === null && lost.has(last.batchId ?? '');
    return follow(file, isLost ? { ...last, since: now, batchId: null } : last, now);
  });
  const isThere = new Set(found.map(({ id }) => id));
  known.gone = [...gone.values(), ...before.values()]
    .filter(({ id, since }) => !isThere.has(id) && since === null)
    .slice(-maxFolderFiles);
  if (!keep()) return;

  for (const [index, { fileName }] of found.entries()) {
    const file = known.files[index];
    if (!file || file.since === null || now - file.since < settledAfter) continue;
    if (await take(db, path, fileName, file, now)) known.changedAt = new Date().toISOString();
    if (!keep()) return;
  }
  if (!readFolder(db).moveDone) return;
  const isMoved = new Set<string>();
  for (const [index, { fileName }] of found.entries()) {
    const file = known.files[index];
    if (!file || file.since !== null || file.problem) continue;
    if (statusOf(db, file) !== 'committed') continue;
    try {
      if (await moveAway(path, fileName, file)) isMoved.add(file.id);
      file.isStuck = false;
    } catch {
      file.isStuck = true;
    }
  }
  known.files = known.files.filter(({ id }) => !isMoved.has(id));
  keep();
}

/** What is known about a file now that it was seen again. */
function follow({ fileName, ...file }: Found, before: Seen | undefined, now: number): Seen {
  if (before?.size === file.size && before.modified === file.modified) {
    // The clock can be put back.
    return before.since !== null && before.since > now ? { ...before, since: now } : before;
  }
  return {
    ...file,
    ...{ name: maskNumbers(fileName), since: now, problem: null, isLasting: false, isStuck: false },
    ...{ batchId: before?.batchId ?? null, batchAt: before?.batchAt ?? null },
    isCopy: before?.isCopy ?? false,
  };
}

/** Reads a file that is whole, and says whether there is another import because of it. */
async function take(
  db: Db,
  folder: string,
  fileName: string,
  file: Seen,
  now: number,
): Promise<boolean> {
  // An empty one is only there for what will be written.
  if (file.size === 0) return false;
  // Which of the two limits is its own shows when it is read.
  if (file.size > maxOwnFileBytes) {
    Object.assign(file, { since: null, problem: tooLargeText, isLasting: true });
    return false;
  }
  let bytes: Uint8Array | null;
  try {
    bytes = await readWhole(join(folder, fileName), file);
  } catch (error) {
    // What is in the way now may be gone later, so this is tried again.
    if (codeOf(error) !== 'ENOENT') {
      file.problem = 'Open Fin cannot open this file. It keeps trying.';
      file.isLasting = now - (file.since ?? now) >= lastsFrom;
    }
    return false;
  }
  if (!bytes) {
    file.since = now;
    return false;
  }
  // The owner can have turned it off while the file was read.
  if (readFolder(db).path !== folder) return false;
  const earlier = file.batchId ? { ...file } : null;
  const fileHash = createHash('sha256').update(bytes).digest('hex');
  const twin = findTwin(db, fileHash);
  const canSave = !wasRefused(db, fileHash);
  if (twin) {
    Object.assign(file, { since: null, problem: null });
    if (twin.id === earlier?.batchId) return false;
    Object.assign(file, { isCopy: true, batchId: twin.id, batchAt: null });
    discardUntouched(db, earlier);
    return false;
  }
  try {
    const name = maskNumbers(fileName);
    const id = await createFromFile(db, { bytes, name, accountId: null }, 'folder');
    discardUntouched(db, earlier);
    const { path, autoSave } = readFolder(db);
    if (autoSave && path === folder && canSave) await saveIfClear(db, id, endsLine(bytes));
    const batchAt = findBatch(db, id).updatedAt;
    Object.assign(file, { since: null, problem: null, isCopy: false, batchId: id, batchAt });
    return true;
  } catch (error) {
    const isRefused = error instanceof HTTPException;
    if (!isRefused) console.error('A file from the folder could not be read:', error);
    const problem = isRefused ? error.message : 'Something went wrong while reading this file.';
    Object.assign(file, { since: null, problem, isLasting: true });
    return false;
  }
}

/** The content of a file, or null when it is no longer the one that was seen. */
async function readWhole(path: string, file: Seen): Promise<Uint8Array | null> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    // One more than there should be, to notice what was added.
    const buffer = Buffer.alloc(file.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const isWhole = length === file.size && isAsBefore(file, await handle.stat());
    return isWhole ? buffer.subarray(0, length) : null;
  } finally {
    await handle.close();
  }
}

/** The import of a file with the same bytes, waiting or in place. */
const findTwin = (db: Db, fileHash: string) =>
  db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.fileHash, fileHash),
        inArray(importBatches.status, ['preview', 'committed']),
      ),
    )
    .orderBy(desc(importBatches.id))
    .get();

/**
 * Whether the owner undid or threw away a file with the same bytes, or it waited for them before a
 * restore. It is theirs to save then.
 */
const wasRefused = (db: Db, fileHash: string) =>
  db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.fileHash, fileHash),
        inArray(importBatches.status, ['undone', 'discarded', 'failed']),
      ),
    )
    .get() !== undefined;

/** Whether the last line is whole. A copy that stopped for a while can end within an amount. */
const endsLine = (bytes: Uint8Array) =>
  /[\r\n]\0?$/.test(Buffer.from(bytes.subarray(-2)).toString('latin1'));

/** Throws away the preview of what the file was before, if the owner has not looked at it yet. */
function discardUntouched(db: Db, earlier: Seen | null) {
  if (!earlier?.batchId || !earlier.batchAt) return;
  const batch = findOwn(db, earlier);
  if (batch?.status === 'preview' && batch.updatedAt === earlier.batchAt) {
    discard(db, earlier.batchId);
  }
}

/** Saves an import that the owner would only have to agree to. Any other one waits for them. */
async function saveIfClear(db: Db, id: string, isWhole: boolean) {
  try {
    const preview = viewPreview(db, findBatch(db, id));
    // An OFX file that is cut off is refused before.
    if (!isWhole && preview.mapping?.format !== 'ofx') return;
    if (isClear(db, preview)) await commitBatch(db, id);
  } catch (error) {
    if (!(error instanceof HTTPException)) console.error('An import could not be saved:', error);
  }
}

/** For each account, how the last OFX file was read that the owner saved for it themselves. */
function readByHand(db: Db) {
  const read = (name: 'keys' | 'byHand') =>
    sql`json_extract(${importBatches.changes}, ${`$.${name}`})`;
  const saved = db
    .select({
      keys: read('keys').mapWith((text: string): BatchChanges['keys'] => JSON.parse(text)),
      byHand: read('byHand').mapWith(
        (text: string): NonNullable<BatchChanges['byHand']> => JSON.parse(text),
      ),
    })
    .from(importBatches)
    .where(and(eq(importBatches.status, 'committed'), isNotNull(read('byHand'))))
    .orderBy(importBatches.committedAt)
    .all();
  return new Map(
    saved.flatMap(({ keys, byHand }) => keys.map(({ accountId }) => [accountId, byHand] as const)),
  );
}

/**
 * Whether nothing is left to ask or to look at: the owner agreed to the way it is read before, or it
 * was checked with real files, or it is an OFX file of the same bank and read as the last one that the
 * owner saved for the account; every account is known by its number; and there is nothing that the
 * page of the import would point out, with one exception. A gap between the balance of the file and
 * what the records come to does not hold a file, or records that lag behind the bank would hold every
 * later one too. The saved import still shows it. Of balances, only these hold a file: one that is not
 * the owner's own for that day, one that is not used, and ones that disagree with the amounts.
 */
export function isClear(db: Db, preview: ImportPreview): boolean {
  const { mapping, mappingFrom, bank, routes, categories, proposed } = preview;
  const isAsByHand = () => {
    const byHand = readByHand(db);
    const { signature } = findPreview(db, preview.id).state;
    return routes.every(({ accountId }) => {
      const last = byHand.get(accountId ?? '');
      // A saved way speaks for itself, and once it is forgotten the owner has to look again.
      if (!last || last.hasWay) return false;
      // Two banks can have the same number for an account, above all when it is short or masked.
      return last.signature === signature && isDeepStrictEqual(last.mapping, mapping);
    });
  };
  const isConfirmed =
    mappingFrom === 'profile' ||
    bank?.isVerified ||
    // The format says how to read the file. A CSV file needs a way that the owner agreed to.
    (mappingFrom === 'detected' && mapping?.format === 'ofx' && isAsByHand());
  // Without names, a file is only known by what its rows look like, and another can look the same.
  const hasNames = mapping && (mapping.format !== 'csv' || mapping.hasHeader);
  const keys = new Map(
    db
      .select()
      .from(accounts)
      .all()
      .map(({ id, importKeys }) => [id, importKeys.map(routeKey)]),
  );
  // Two banks can both call an account "Chequing", so a name does not say which one it is.
  const isNumber = (key: string) => key.replaceAll(/\D/g, '').length >= 4;
  const isKnown = ({ key, accountId }: ImportRoute) =>
    isNumber(key) && keys.get(accountId ?? '')?.includes(routeKey(key));
  const isDisputed = ({ accountId, date, balance, kept }: ImportBalance) => {
    const isDay = and(eq(anchors.accountId, accountId), eq(anchors.date, date));
    return kept && db.select().from(anchors).where(isDay).get()?.balance !== balance;
  };
  const remarks = [
    ...[preview.blockers.length, proposed.invalid, proposed.match, preview.linesLeftOut],
    ...[preview.reusedIds, preview.balancesLeftOut.length, preview.slowRuleIds.length],
    categories.filter(({ categoryId }) => !categoryId).length,
    ...[preview.newTags.length, preview.notedRows, preview.balances.filter(isDisputed).length],
  ];
  return (
    !!isConfirmed &&
    !!hasNames &&
    routes.every(isKnown) &&
    remarks.every((count) => count === 0) &&
    !preview.hasInvestments &&
    !preview.balanceDisagrees
  );
}

/** Moves an imported file, unless it is another one by now. Never replaces a file. */
async function moveAway(path: string, fileName: string, file: Seen): Promise<boolean> {
  const from = join(path, fileName);
  const stats = await lstat(from);
  if (!stats.isFile() || !isAsBefore(file, stats)) return false;
  const target = join(path, doneFolder);
  await mkdir(target).catch((error) => {
    if (codeOf(error) !== 'EEXIST') throw error;
  });
  if (!(await lstat(target)).isDirectory()) throw new Error('Something else has this name');
  const to = await reserveName(target, fileName);
  try {
    await rename(from, to);
  } catch (error) {
    await rm(to, { force: true });
    throw error;
  }
  return true;
}

/** Makes an empty file with a name that was free, so that nothing else can take it. */
async function reserveName(folder: string, fileName: string): Promise<string> {
  const { name, ext } = parse(fileName);
  for (let count = 1; ; count++) {
    const path = join(folder, count === 1 ? fileName : `${name} (${count})${ext}`);
    try {
      await (await open(path, 'wx')).close();
      return path;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST' || count > 1000) throw error;
    }
  }
}

type WithDb = <T>(work: (db: Db) => T | Promise<T>) => Promise<T>;

/**
 * Looks at the folder every few seconds. Returns a way to stop. Each look asks for the database
 * again, as a restore can put another one in its place.
 */
export function startFolderWatch(
  withDb: WithDb,
  { look = scanFolder, reach = readdir }: Partial<Watching> = {},
) {
  let timer: NodeJS.Timeout;
  let isStopped = false;
  let lastFailure = '';
  const run = async () => {
    try {
      const path = await withDb((db) => readFolder(db).path);
      if (path) {
        // A network drive can take long to answer, and a restore waits for whoever has the database.
        await reach(path).catch(() => null);
        if (!isStopped) await withDb((db) => look(db));
      }
      lastFailure = '';
    } catch (error) {
      if (!isStopped && String(error) !== lastFailure) {
        console.error('The import folder could not be looked at:', error);
      }
      lastFailure = String(error);
    }
    // Only now, so that a slow drive is never asked twice at once.
    if (!isStopped) timer = setTimeout(run, lookEvery);
  };
  timer = setTimeout(run, lookEvery);
  return () => {
    isStopped = true;
    clearTimeout(timer);
  };
}

/** What a watch does, for tests. */
interface Watching {
  look: (db: Db) => Promise<void>;
  reach: (path: string) => Promise<unknown>;
}
