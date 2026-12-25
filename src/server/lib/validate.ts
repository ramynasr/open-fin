import { zValidator } from '@hono/zod-validator';
import type { ValidationTargets } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ZodType } from 'zod';

const jsonType = /^application\/json\s*(;|$)/i;

/**
 * `zValidator`, except that a failure is answered in the shared error shape (see errors.ts), and
 * that a body must say it is JSON. Hono reads any other as `{}`, and a schema whose fields can all
 * be left out would take that for a request to change nothing.
 */
export const validate = <T extends ZodType, Target extends keyof ValidationTargets>(
  target: Target,
  schema: T,
) => {
  const check = zValidator(target, schema, (result) => {
    if (!result.success) {
      throw new HTTPException(400, {
        message: 'Some of the values sent are not valid',
        cause: result.error,
      });
    }
  });
  const guarded: typeof check = (c, next) => {
    if (target === 'json' && !jsonType.test(c.req.header('content-type') ?? '')) {
      throw new HTTPException(400, { message: 'Send the values as JSON, as application/json' });
    }
    return check(c, next);
  };
  return guarded;
};
