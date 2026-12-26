import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, sep } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, MiddlewareHandler } from 'hono';
import { except } from 'hono/combine';
import { compress } from 'hono/compress';
import { etag } from 'hono/etag';

export const isApi = (path: string) => path === '/api' || path.startsWith('/api/');

/** Gives a header to an answer that has none of that name. */
function addHeader(c: Context, name: string, value: string) {
  if (!c.res.headers.has(name)) c.header(name, value);
}

/**
 * What every answer tells the browser: no other site may show it in a frame or hear where a link came
 * from, it is only what it says it is, and a page runs nothing but the scripts of the app itself.
 * Records do not stay behind in the browser.
 */
export function secured(webRoot?: string): MiddlewareHandler {
  const policy = [
    "default-src 'self'",
    ["script-src 'self'", ...inlineScripts(webRoot)].join(' '),
    // Charts, messages and measured lists bring styles of their own.
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return async (c, next) => {
    await next();
    addHeader(c, 'Content-Security-Policy', policy);
    addHeader(c, 'X-Frame-Options', 'DENY');
    addHeader(c, 'X-Content-Type-Options', 'nosniff');
    // `no-referrer` would also take away the `Origin` that `onlySameOrigin` goes by.
    addHeader(c, 'Referrer-Policy', 'same-origin');
    if (isApi(c.req.path)) addHeader(c, 'Cache-Control', 'no-store');
  };
}

/** The scripts within the page, such as the one that sets the theme, each by what it holds. */
function inlineScripts(webRoot?: string): string[] {
  const page = webRoot && join(webRoot, 'index.html');
  if (!page || !existsSync(page)) return [];
  return [...readFileSync(page, 'utf8').matchAll(/<script>(.*?)<\/script>/gs)].map(
    ([, script = '']) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`,
  );
}

const shrink = compress();

/** Sends text compressed. What is saved as a file, such as a backup, goes as it is. */
export const compressed: MiddlewareHandler = async (c, next) => {
  await next();
  if (!c.res.headers.has('content-disposition')) await shrink(c, async () => {});
};

/** The files of the web app, and its page for every address that is not a file or of the API. */
export function webFiles(webRoot: string) {
  const hashed = join(webRoot, 'assets') + sep;
  const file = serveStatic({
    root: webRoot,
    onFound: (path, c) => {
      // Another content has another name there. The rest can change with the next version.
      const isForEver = path.startsWith(hashed);
      c.header('Cache-Control', isForEver ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  const page = serveStatic({
    root: webRoot,
    path: 'index.html',
    onFound: (_, c) => c.header('Cache-Control', 'no-cache'),
  });
  const tagged = etag();
  return {
    files: except(
      (c) => isApi(c.req.path),
      notSince,
      // A part would get a tag of its own, which does not stand for the file.
      (c, next) => (c.req.header('range') ? next() : tagged(c, next)),
      file,
    ),
    /** Comes after `files`, which also tag it. */
    page: ((c, next) =>
      isApi(c.req.path) || extname(c.req.path) !== ''
        ? next()
        : page(c, next)) as MiddlewareHandler,
  };
}

/**
 * Answers a browser that only knows the time of a file. That has to be the very same time: an older
 * version of the app that is put back has files from before.
 */
const notSince: MiddlewareHandler = async (c, next) => {
  await next();
  const time = c.req.header('if-modified-since');
  if (!time || c.req.header('if-none-match') || c.res.status !== 200) return;
  if (c.res.headers.get('last-modified') !== time) return;
  await c.res.body?.cancel();
  c.res = new Response(null, { status: 304 });
  c.res.headers.delete('content-length');
};
