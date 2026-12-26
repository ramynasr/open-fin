import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { loginNeeded, type WaitDetails, waitText } from '../../../shared/access.ts';
import { fail } from '../../lib/errors.ts';
import { Attempts } from './attempts.ts';
import { hashPassword, isPassword } from './hashing.ts';
import { AccessStore, sessionLife } from './store.ts';

/** What works without signing in, besides the files of the web app. Nothing that is added later does. */
const open = new Set([
  'GET /api/health',
  'HEAD /api/health',
  'GET /api/access',
  'POST /api/access/login',
]);

/** Who may use the app. One for each app, kept as `c.var.access`. */
export class Access {
  readonly #store: AccessStore;
  readonly #attempts: Attempts;

  constructor(databasePath: string, attempts = new Attempts()) {
    this.#store = new AccessStore(databasePath);
    this.#attempts = attempts;
  }

  get hasPassword(): boolean {
    return this.#store.read() !== null;
  }

  /** Whether anyone may ask this, signed in or not. */
  readonly isOpen = ({ req }: Context) => open.has(`${req.method} ${req.path}`);

  /** Lets a request through when there is no password, or when it is signed in. */
  readonly guard: MiddlewareHandler = async (c, next) => {
    c.set('access', this);
    if (this.isOpen(c)) return next();
    if (!this.hasPassword) return next();
    const token = this.#tokenOf(c);
    const session = token ? this.#store.use(token) : 'no';
    if (!token || session === 'no') {
      return fail(401, 'Sign in to Open Fin first', { code: loginNeeded });
    }
    await next();
    // Nothing stays behind in the browser for whoever sits there after signing out.
    if (!c.res.headers.has('cache-control')) c.header('Cache-Control', 'no-store');
    // The request itself may have ended the session.
    if (session === 'extended' && this.isSignedIn(c)) this.#giveCookie(c, token);
  };

  isSignedIn(c: Context): boolean {
    if (!this.hasPassword) return true;
    const token = this.#tokenOf(c);
    return token !== undefined && this.#store.use(token) !== 'no';
  }

  async signIn(c: Context, password: string) {
    await this.#check(c, password);
    this.#giveCookie(c, this.#store.signIn());
  }

  signOut(c: Context) {
    const token = this.#tokenOf(c);
    this.#takeCookies(c);
    if (token) this.#store.signOut(token);
  }

  /** Sets the first password, or another one, which signs out every other browser. */
  async setPassword(c: Context, next: string, current: string | undefined) {
    const before = this.#store.read();
    if (before) {
      if (current === undefined)
        fail(422, 'Enter the current password', { code: 'wrong_password' });
      await this.#check(c, current);
    }
    const hash = await hashPassword(next);
    this.#expectSame(before?.password.key);
    this.#giveCookie(c, this.#store.setPassword(hash));
  }

  async removePassword(c: Context, current: string) {
    await this.#check(c, current);
    this.#takeCookies(c);
    this.#store.removePassword();
  }

  /** Ends the request unless the password is right. */
  async #check(c: Context, password: string) {
    const { password: hash } = this.#store.read() ?? fail(409, 'There is no password');
    const from = addressOf(c);
    const wait = this.#attempts.begin(from);
    if (wait > 0) refuseUntil(c, wait, 429, 'too_many_attempts', 'Too many wrong passwords');
    if (!(await isPassword(password, hash))) {
      const next = this.#attempts.waitFor(from);
      refuseUntil(c, next, 422, 'wrong_password', 'That is not the password');
    }
    this.#attempts.succeed(from);
    this.#expectSame(hash.key);
  }

  /** Checking and hashing take a moment, in which the password can be changed elsewhere. */
  #expectSame(key: string | undefined) {
    if (this.#store.read()?.password.key !== key) {
      fail(409, 'The password was changed just now. Try again.');
    }
  }

  #cookieNames() {
    const id = this.#store.read()?.id;
    // Over plain HTTP a browser refuses to replace a cookie that it got over HTTPS.
    return id && { secure: `__Secure-openfin_${id}`, plain: `openfin_${id}` };
  }

  #tokenOf(c: Context): string | undefined {
    const names = this.#cookieNames();
    return names ? (getCookie(c, names.secure) ?? getCookie(c, names.plain)) : undefined;
  }

  #giveCookie(c: Context, token: string) {
    const names = this.#cookieNames();
    if (!names) return;
    // A request that only reads may not say how the browser came, but this cookie comes by HTTPS alone.
    const secure = isHttps(c) || getCookie(c, names.secure) === token;
    setCookie(c, secure ? names.secure : names.plain, token, {
      path: '/api',
      httpOnly: true,
      sameSite: 'Strict',
      secure,
      maxAge: sessionLife / 1000,
    });
  }

  #takeCookies(c: Context) {
    const names = this.#cookieNames();
    if (!names) return;
    deleteCookie(c, names.plain, { path: '/api' });
    if (isHttps(c)) deleteCookie(c, names.secure, { path: '/api', secure: true });
  }
}

/** Whether the browser came by HTTPS. The server itself only speaks HTTP, behind a proxy or not. */
const isHttps = (c: Context) =>
  new URL(c.req.url).protocol === 'https:' ||
  /^https\b/i.test(c.req.header('x-forwarded-proto') ?? '') ||
  (c.req.header('origin') ?? '').startsWith('https://');

/**
 * Whoever holds the other end of the connection. Behind a proxy that is the proxy: what it says
 * about the sender could as well have been made up by the sender.
 */
const addressOf = (c: Context): string => c.env?.incoming?.socket?.remoteAddress ?? 'unknown';

/** Refuses a password, and says how long no other one is looked at, in milliseconds. */
function refuseUntil(c: Context, wait: number, status: 422 | 429, code: string, reason: string) {
  if (wait <= 0) fail(status, reason, { code });
  const details: WaitDetails = { waitSeconds: Math.ceil(wait / 1000) };
  c.header('Retry-After', String(details.waitSeconds));
  fail(status, `${reason}. Try again in ${waitText(details.waitSeconds)}.`, { code, details });
}
