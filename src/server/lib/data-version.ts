import type { MiddlewareHandler } from 'hono';
import { changesHeader, dataVersionHeader } from '../../shared/data.ts';
import { fail } from './errors.ts';

/**
 * Says in every answer which set of records it is from. A page sends the same header with a change.
 * One that still shows the records from before a restore is refused, as its ids and amounts are not
 * those of the records that are there now.
 */
export const onlyCurrentData: MiddlewareHandler = async (c, next) => {
  const { live } = c.var;
  const seen = c.req.header(dataVersionHeader);
  if (seen && seen !== live.version && !['GET', 'HEAD'].includes(c.req.method)) {
    c.header(dataVersionHeader, live.version);
    fail(409, 'Other records were restored since this page was opened. Nothing was changed.', {
      code: 'data_replaced',
    });
  }
  await next();
  c.header(dataVersionHeader, live.version);
};

/** Fits no state, so that whoever reads it looks again. */
const unsure = 'unsure';

/**
 * Says in every answer up to which change of the records it is, for a page to know whether what it
 * shows still holds. A page that made a change need not ask for everything again because of it, so its
 * answer names the state before and after, unless something else may have changed them meanwhile.
 * Whoever is not signed in learns nothing of how much goes on.
 */
export const tellChanges: MiddlewareHandler = async (c, next) => {
  const { live, access } = c.var;
  if (access.isOpen(c)) return next();
  const { state: before, lent } = live;
  await next();
  const { state: after } = live;
  const isAlone = lent.now === 1 && live.lent.ever === lent.ever;
  const own = isAlone ? `${before} ${after}` : unsure;
  c.header(changesHeader, after === before ? before : own);
};
