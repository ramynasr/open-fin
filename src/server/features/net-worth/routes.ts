import { Hono } from 'hono';
import { today } from '../../../shared/dates.ts';
import { netWorthQuery } from '../../../shared/net-worth.ts';
import { validate } from '../../lib/validate.ts';
import { readNetWorth } from './service.ts';

export const netWorthRoutes = new Hono().get('/', validate('query', netWorthQuery), (c) =>
  c.json(readNetWorth(c.var.db, c.req.valid('query').range, today())),
);
