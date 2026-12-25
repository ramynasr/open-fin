import { createReadStream, createWriteStream, statSync } from 'node:fs';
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
 *
 * Attached files are to follow as `attachments/<storage key>`, with format version 2.
 */
const manifestSchema = z.object({
  format: z.literal('open-fin-backup'),
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
});
const formatVersion = 1;
const manifestName = 'manifest.json';
const databaseName = 'openfin.db';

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

/** The backup of a database file that nobody is writing to. `onEnd` runs when it is sent or given up. */
export function writeArchive(databaseFile: string, createdAt: Date, onEnd: () => void) {
  async function* parts() {
    const manifest = Buffer.from(
      JSON.stringify({
        format: 'open-fin-backup',
        version: formatVersion,
        createdAt: createdAt.toISOString(),
      }),
    );
    yield tarHeader(manifestName, manifest.length, createdAt);
    yield manifest;
    yield Buffer.alloc(padding(manifest.length));
    const { size } = statSync(databaseFile);
    yield tarHeader(databaseName, size, createdAt);
    yield* createReadStream(databaseFile);
    yield Buffer.alloc(padding(size) + 2 * block);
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

/** The size of the next file, which must have this name. A name in the archive is never used as a path. */
async function expectFile(bytes: Bytes, name: string): Promise<number> {
  const header = await bytes.all(block);
  const text = (from: number, to: number) => header.toString('latin1', from, to).split('\0', 1)[0];
  const isWhole = Number.parseInt(text(148, 156) ?? '', 8) === checksumOf(header);
  const size = Number.parseInt(text(124, 136) ?? '', 8);
  if (
    !isWhole ||
    text(0, 100) !== name ||
    !'0\0'.includes(text(156, 157) || '\0') ||
    !(size >= 0)
  ) {
    notABackup('This is not a backup of Open Fin');
  }
  return size;
}

/** Writes the database in a backup to `target`, and returns when the backup was made. */
export async function readArchive(file: string, target: string, limit: number): Promise<string> {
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
    await pipeline(bytes.exactly(size), createWriteStream(target, { flags: 'wx', mode: 0o600 }));
    await bytes.all(padding(size));
    // To the very end, where gzip keeps its checksum.
    for (let part = await bytes.some(block); part.length > 0; part = await bytes.some(block)) {
      if (part.some((byte) => byte !== 0))
        notABackup('The backup holds a file that is unknown here');
    }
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
