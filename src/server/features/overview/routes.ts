import { Hono } from 'hono';
import { overviewLayoutUpdate } from '../../../shared/overview.ts';
import { validate } from '../../lib/validate.ts';
import { readLayout, saveLayout } from './service.ts';

export const overviewRoutes = new Hono()
  .get('/layout', (c) => c.json(readLayout(c.var.db)))
  .put('/layout', validate('json', overviewLayoutUpdate), (c) => {
    saveLayout(c.var.db, c.req.valid('json'));
    return c.body(null, 204);
  });
