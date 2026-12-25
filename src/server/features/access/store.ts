import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { z } from 'zod';
import { keepPrivate } from '../../../db/client.ts';
import { fail } from '../../lib/errors.ts';
import { type PasswordHash, passwordHash } from './hashing.ts';

const day = 24 * 60 * 60 * 1000;
/** A browser that did not come by for this long has to sign in again. */
export const sessionLife = 30 * day;
/** After this long it has to in any case, so that a token that someone copied does not work for ever. */
export const longestSession = 90 * day;
const mostSessions = 50;

const contents = z.object({
  version: z.literal(1),
  /** Names the cookie. Two copies of Open Fin on one machine would otherwise sign each other out. */
  id: z.string().regex(/^[0-9a-f]{8}$/),
  password: passwordHash,
  /** Only the hash of each token, so that the file does not let anyone in. */
  sessions: z.array(
    z.object({
      token: z.string().regex(/^[0-9a-f]{64}$/),
      signedIn: z.number().nonnegative(),
      lastUsed: z.number().nonnegative(),
    }),
  ),
});
type Contents = z.infer<typeof contents>;

/** Beside the database and not in it: a backup then holds no password, and a restore changes none. */
export const accessFile = (databasePath: string) => `${databasePath}.access.json`;

const hashToken = (token: string) => createHash('sha256').update(token).digest();
const isExpired = ({ signedIn, lastUsed }: Contents['sessions'][number]) =>
  Date.now() - lastUsed >= sessionLife || Date.now() - signedIn >= longestSession;

/**
 * The password and who is signed in. Without the file there is no password. It is looked at for
 * every request, so that `pnpm reset-password` works while the server runs. Every change reads and
 * writes it in one go, without anything in between.
 */
export class AccessStore {
  readonly #file: string | null;
  #contents: Contents | null = null;
  #seen = '';

  /** Takes the path of the database. For `:memory:` this is kept in memory as well. */
  constructor(databasePath: string) {
    this.#file = databasePath === ':memory:' ? null : accessFile(databasePath);
    if (this.#file) keepPrivate([this.#file]);
  }

  /** The hash of the password and the name of the cookie, or null when there is no password. */
  read(): { id: string; password: PasswordHash } | null {
    return this.#load();
  }

  /** Puts a password in place, and signs everyone out but whoever gets the token this returns. */
  setPassword(password: PasswordHash): string {
    const id = this.#load()?.id ?? randomBytes(4).toString('hex');
    return this.#addSession({ version: 1, id, password, sessions: [] });
  }

  removePassword() {
    if (this.#file) rmSync(this.#file, { force: true });
    this.#contents = null;
    this.#seen = '';
  }

  /** Gives the token for the cookie. */
  signIn(): string {
    const now = this.#load() ?? fail(409, 'There is no password to sign in with');
    return this.#addSession(now);
  }

  /** Whether the token is signed in, and whether its time was just extended. */
  use(token: string): 'no' | 'yes' | 'extended' {
    const now = this.#load();
    const session = now?.sessions.find(isFor(token));
    if (!now || !session || isExpired(session)) return 'no';
    // Once a day is enough, and spares the disk.
    if (Date.now() - session.lastUsed < day) return 'yes';
    const sessions = now.sessions.map((other) =>
      other === session ? { ...session, lastUsed: Date.now() } : other,
    );
    try {
      this.#write({ ...now, sessions });
    } catch {
      // A full disk is no reason to refuse someone who is signed in.
      return 'yes';
    }
    return 'extended';
  }

  signOut(token: string) {
    const now = this.#load();
    if (!now) return;
    const isToken = isFor(token);
    this.#write({ ...now, sessions: now.sessions.filter((session) => !isToken(session)) });
  }

  #addSession(before: Contents): string {
    const token = randomBytes(32).toString('base64url');
    const others = before.sessions
      .filter((session) => !isExpired(session))
      .sort((a, b) => b.lastUsed - a.lastUsed)
      .slice(0, mostSessions - 1);
    const now = Date.now();
    const added = { token: hashToken(token).toString('hex'), signedIn: now, lastUsed: now };
    this.#write({ ...before, sessions: [added, ...others] });
    return token;
  }

  #load(): Contents | null {
    if (!this.#file) return this.#contents;
    try {
      const { ino, mtimeNs, size } = statSync(this.#file, { bigint: true });
      const seen = `${ino} ${mtimeNs} ${size}`;
      if (seen !== this.#seen) {
        this.#contents = contents.parse(JSON.parse(readFileSync(this.#file, 'utf8')));
        this.#seen = seen;
      }
    } catch (error) {
      this.#contents = null;
      this.#seen = '';
      // Anything but a missing file keeps everyone out. What is in it is not for the message.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        fail(503, 'The file with the password cannot be read. See "Password" in the README.', {
          code: 'password_unreadable',
        });
      }
    }
    return this.#contents;
  }

  #write(next: Contents) {
    if (this.#file) {
      const unfinished = `${this.#file}.new`;
      rmSync(unfinished, { force: true });
      const file = openSync(unfinished, 'wx', 0o600);
      try {
        writeFileSync(file, `${JSON.stringify(next)}\n`);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      renameSync(unfinished, this.#file);
      // Read again the next time, which also checks what was written.
      this.#seen = '';
    }
    this.#contents = next;
  }
}

function isFor(token: string) {
  const wanted = hashToken(token);
  return (session: { token: string }) => timingSafeEqual(Buffer.from(session.token, 'hex'), wanted);
}
