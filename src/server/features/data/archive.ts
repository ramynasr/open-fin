import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, mkdirSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { z } from 'zod';
import { fail } from '../../lib/errors.ts';

/**
 * A backup is a gzipped tar file, which any system can open, with these files in this order:
 *
 * - `manifest.json`: what this is, the version of the format, and when it was made
 * - `openfin.db`: the SQLite database
 * - `attachments/<sha256>`: each attached file, named after its contents. Version 2 of the format
 */
const manifestSchema = z.object({
  format: z.literal('open-fin-backup'),
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
});
/** The newest it can read. A backup without attached files says 1, so that an older app takes it too. */
const formatVersion = 2;
const manifestName = 'manifest.json';
const databaseName = 'openfin.db';
const filePrefix = 'attachments/';
/** Far more than anyone attaches, and few enough not to fill a disk with names. */
const mostFiles = 100_000;

const block = 512;
const padding = (size: number) => (block - (size % block)) % block;

function tarHeader(name: string, size: number, time: Date): Buffer {
  const header = Buffer.alloc(block);
  const octal = (value: number, length: number) =>
    `${value.toString(8).padStart(length - 1, '0')}\0`;
  header.write(name, 0);
  header.write(octal(0o600, 8), 100);
  header.write(octal(0, 8), 108);
  header.write(octal(0, 8), 116);
  header.write(octal(size, 12), 124);
  header.write(octal(Math.floor(time.getTime() / 1000), 12), 136);
  header.write('0', 156);
  header.write('ustar\0' + '00', 257);
  header.write(`${checksumOf(header).toString(8).padStart(6, '0')}\0 `, 148);
  return header;
}

/** The sum of all bytes, with those of the checksum itself taken for spaces. */
const checksumOf = (header: Buffer) =>
  header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);

/** The backup of files that nobody is writing to. `onEnd` runs when it is sent or given up. */
export function writeArchive(
  { database, files, filesFolder }: { database: string; files: string[]; filesFolder: string },
  createdAt: Date,
  onEnd: () => void,
) {
  async function* entry(name: string, path: string) {
    const { size } = statSync(path);
    yield tarHeader(name, size, createdAt);
    yield* createReadStream(path);
    yield Buffer.alloc(padding(size));
  }
  async function* parts() {
    const manifest = Buffer.from(
      JSON.stringify({
        format: 'open-fin-backup',
        version: files.length > 0 ? 2 : 1,
        createdAt: createdAt.toISOString(),
      }),
    );
    yield tarHeader(manifestName, manifest.length, createdAt);
    yield manifest;
    yield Buffer.alloc(padding(manifest.length));
    yield* entry(databaseName, database);
    for (const name of files) yield* entry(filePrefix + name, join(filesFolder, name));
    yield Buffer.alloc(2 * block);
  }
  const zipped = createGzip();
  pipeline(parts, zipped)
    // The browser sees a download that broke off, and the end of the file is missing from it.
    .catch(() => {})
    .finally(onEnd);
  return Readable.toWeb(zipped) as ReadableStream<Uint8Array>;
}

const notABackup = (message: string): never => fail(422, message, { code: 'not_a_backup' });

/** Hands out a stream of bytes in pieces of the size that is asked for. */
class Bytes {
  #source: AsyncIterator<Buffer>;
  #rest: Buffer = Buffer.alloc(0);
  #left: number;

  constructor(source: AsyncIterable<Buffer>, limit: number) {
    this.#source = source[Symbol.asyncIterator]();
    this.#left = limit;
  }

  /** The next bytes, at most `size` of them. None at the end. */
  async some(size: number): Promise<Buffer> {
    if (this.#rest.length === 0) {
      const { value, done } = await this.#source.next();
      if (done) return Buffer.alloc(0);
      this.#left -= value.length;
      if (this.#left < 0) fail(422, 'The backup is larger than this server can take');
      this.#rest = value;
    }
    const part = this.#rest.subarray(0, size);
    this.#rest = this.#rest.subarray(size);
    return part;
  }

  async *exactly(size: number) {
    for (let missing = size; missing > 0; ) {
      const part = await this.some(missing);
      if (part.length === 0) notABackup('The backup is not complete');
      missing -= part.length;
      yield part;
    }
  }

  async all(size: number) {
    const parts: Buffer[] = [];
    for await (const part of this.exactly(size)) parts.push(part);
    return Buffer.concat(parts);
  }
}

/** The next file, or null at the end. Its name is only compared, and never used as a path. */
async function nextFile(bytes: Bytes): Promise<{ name: string; size: number } | null> {
  const header = await bytes.all(block);
  if (header.every((byte) => byte === 0)) return null;
  const text = (from: number, to: number) => header.toString('latin1', from, to).split('\0', 1)[0];
  const isWhole = Number.parseInt(text(148, 156) ?? '', 8) === checksumOf(header);
  const size = Number.parseInt(text(124, 136) ?? '', 8);
  if (!isWhole || !'0\0'.includes(text(156, 157) || '\0') || !(size >= 0)) {
    notABackup('This is not a backup of Open Fin');
  }
  return { name: text(0, 100) ?? '', size };
}

async function expectFile(bytes: Bytes, name: string): Promise<number> {
  const next = await nextFile(bytes);
  return next?.name === name ? next.size : notABackup('This is not a backup of Open Fin');
}

/** Writes an attached file under the name of its contents, which it has to match. */
async function readAttached(bytes: Bytes, size: number, name: string, folder: string) {
  const hash = createHash('sha256');
  await pipeline(
    bytes.exactly(size),
    async function* (parts: AsyncIterable<Buffer>) {
      for await (const part of parts) {
        hash.update(part);
        yield part;
      }
    },
    createWriteStream(join(folder, name), { flags: 'wx', mode: 0o600 }),
  );
  if (hash.digest('hex') !== name) {
    fail(422, 'A file in this backup is damaged, so it was not restored', {
      code: 'damaged_backup',
    });
  }
  await bytes.all(padding(size));
}

/** Sees to it that files are on the disk. After writing them all, as in between it takes far longer. */
async function flush(files: string[]) {
  const left = files.values();
  const flushNext = async () => {
    for (const path of left) {
      const file = await open(path, 'r+');
      try {
        await file.sync();
      } finally {
        await file.close();
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, flushNext));
}

/** Unpacks a backup, with the attached files in a folder of their own. Returns when it was made. */
export async function readArchive(
  file: string,
  to: { database: string; filesFolder: string },
  limit: number,
): Promise<string> {
  const unzipped = createGunzip();
  const reading = pipeline(createReadStream(file), unzipped);
  // Told below, where reading from `unzipped` fails in the same way.
  reading.catch(() => {});
  try {
    const bytes = new Bytes(unzipped, limit);
    const manifestSize = await expectFile(bytes, manifestName);
    if (manifestSize > 64 * 1024) notABackup('This is not a backup of Open Fin');
    const manifest = readManifest(await bytes.all(manifestSize));
    await bytes.all(padding(manifestSize));

    const size = await expectFile(bytes, databaseName);
    await pipeline(
      bytes.exactly(size),
      createWriteStream(to.database, { flags: 'wx', mode: 0o600 }),
    );
    await bytes.all(padding(size));
    const names = new Set<string>();
    for (let next = await nextFile(bytes); next; next = await nextFile(bytes)) {
      const [, name] = /^attachments\/([0-9a-f]{64})$/.exec(next.name) ?? [];
      if (manifest.version < 2 || !name || names.has(name) || names.size === mostFiles) {
        return notABackup('The backup holds a file that is unknown here');
      }
      if (names.size === 0) mkdirSync(to.filesFolder, { mode: 0o700 });
      names.add(name);
      await readAttached(bytes, next.size, name, to.filesFolder);
    }
    // To the very end, where gzip keeps its checksum.
    for (let part = await bytes.some(block); part.length > 0; part = await bytes.some(block)) {
      if (part.some((byte) => byte !== 0))
        notABackup('The backup holds a file that is unknown here');
    }
    await flush([...names].map((name) => join(to.filesFolder, name)));
    return manifest.createdAt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code?.startsWith('Z_')) {
      notABackup('The backup is damaged or not complete');
    }
    throw error;
  } finally {
    unzipped.destroy();
  }
}

function readManifest(text: Buffer) {
  let content: unknown;
  try {
    content = JSON.parse(text.toString());
  } catch {}
  const manifest = manifestSchema.safeParse(content).data;
  if (!manifest) return notABackup('This is not a backup of Open Fin');
  if (manifest.version > formatVersion) {
    fail(422, 'A newer version of Open Fin made this backup. Update Open Fin, then try again.', {
      code: 'newer_backup',
    });
  }
  return manifest;
}
