import type { MiddlewareHandler } from 'hono';
import { dataVersionHeader } from '../../shared/data.ts';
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
