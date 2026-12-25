import type { MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { hostName } from '../env.ts';

/**
 * Refuses requests addressed to a host name we do not know. Without this, a hostile page could
 * point its own domain at this machine (DNS rebinding) and read the records as if it were us.
 */
export function onlyHosts(extraHosts: string[]): MiddlewareHandler {
  const allowed = new Set(['localhost', '127.0.0.1', '::1', ...extraHosts].map(hostName));
  return async (c, next) => {
    const host = hostName(c.req.header('host') ?? new URL(c.req.url).host);
    if (!host || !allowed.has(host)) {
      throw new HTTPException(403, {
        message: `Unknown host "${host ?? ''}". To allow it, add it to OPENFIN_ALLOWED_HOSTS.`,
      });
    }
    await next();
  };
}

const isRead = (method: string) => ['GET', 'HEAD', 'OPTIONS'].includes(method);

/**
 * Refuses changes sent by another site's page, whatever they carry. Every browser says where a change
 * comes from, over plain HTTP only with `Origin`. Scripts send neither header, so they pass.
 */
export const onlySameOrigin: MiddlewareHandler = async (c, next) => {
  const site = c.req.header('sec-fetch-site');
  const origin = c.req.header('origin');
  const isOwn = site
    ? site === 'same-origin'
    : !origin || isSameHost(origin, c.req.header('host') ?? new URL(c.req.url).host);
  if (!isRead(c.req.method) && !isOwn) {
    throw new HTTPException(403, { message: 'This change was sent by the page of another site' });
  }
  await next();
};

/** Compares without the scheme: behind a proxy the browser uses HTTPS and this server does not. */
function isSameHost(origin: string, host: string): boolean {
  if (!URL.canParse(origin)) return false;
  const { protocol, host: sender } = new URL(origin);
  const own = `${protocol}//${host}`;
  return sender !== '' && URL.canParse(own) && new URL(own).host === sender;
}
