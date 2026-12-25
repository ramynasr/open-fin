import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  type AccessStatus,
  passwordChange,
  passwordRemoval,
  signInRequest,
} from '../../../shared/access.ts';
import { fail } from '../../lib/errors.ts';
import { validate } from '../../lib/validate.ts';

/** The password. Never put a value from these requests in a message or in the log. */
export const accessRoutes = new Hono()
  // Anyone on the network can send these, so there is little to read.
  .use(bodyLimit({ maxSize: 16 * 1024, onError: () => fail(413, 'That is too much to read') }))
  .get('/', (c) => {
    const { access } = c.var;
    const status: AccessStatus = {
      hasPassword: access.hasPassword,
      signedIn: access.isSignedIn(c),
    };
    return c.json(status);
  })
  /** For a page to find out that it was signed out elsewhere. */
  .get('/session', (c) => c.body(null, 204))
  .post('/login', validate('json', signInRequest), async (c) => {
    await c.var.access.signIn(c, c.req.valid('json').password);
    return c.body(null, 204);
  })
  .post('/logout', (c) => {
    c.var.access.signOut(c);
    return c.body(null, 204);
  })
  .put('/password', validate('json', passwordChange), async (c) => {
    const { current, next } = c.req.valid('json');
    await c.var.access.setPassword(c, next, current);
    return c.body(null, 204);
  })
  .post('/password/remove', validate('json', passwordRemoval), async (c) => {
    await c.var.access.removePassword(c, c.req.valid('json').current);
    return c.body(null, 204);
  });
