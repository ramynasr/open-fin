import { Hono } from 'hono';
import { referenceQuery } from '../../../shared/reference.ts';
import { validate } from '../../lib/validate.ts';
import { readReference } from './service.ts';

export const referenceRoutes = new Hono().get('/', validate('query', referenceQuery), (c) =>
  c.json(readReference(c.var.db, c.req.valid('query').include === 'hidden')),
);
