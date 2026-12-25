import type { MiddlewareHandler } from 'hono';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { urlHost } from '../env.ts';

/**
 * Refuses requests addressed to a host name we do not know. Without this, a hostile page could
 * point its own domain at this machine (DNS rebinding) and read the records as if it were us.
 */
export function onlyHosts(extraHosts: string[]): MiddlewareHandler {
  const allowed = new Set(
    ['localhost', '127.0.0.1', '::1', ...extraHosts].map((host) => urlHost(host).toLowerCase()),
  );
  return async (c, next) => {
    const url = `http://${c.req.header('host') ?? new URL(c.req.url).host}`;
    const hostname = URL.canParse(url) ? new URL(url).hostname : '';
    if (!allowed.has(hostname)) {
      throw new HTTPException(403, {
        message: `Unknown host "${hostname}". To allow it, add it to OPENFIN_ALLOWED_HOSTS.`,
      });
    }
    await next();
  };
}

const checkOrigin = csrf();

/** Refuses changes sent by another site's page. Scripts send neither header, so they pass. */
export const onlySameOrigin: MiddlewareHandler = (c, next) =>
  c.req.header('origin') || c.req.header('sec-fetch-site') ? checkOrigin(c, next) : next();
