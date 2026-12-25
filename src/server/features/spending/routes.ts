import { Hono } from 'hono';
import { filterQuery } from '../../../shared/filters.ts';
import { spendingQuery } from '../../../shared/spending.ts';
import { validate } from '../../lib/validate.ts';
import { readSpending } from './service.ts';

export const spendingRoutes = new Hono().get(
  '/',
  validate('query', spendingQuery.and(filterQuery)),
  (c) => {
    const { period, per, by, compare, ...filter } = c.req.valid('query');
    return c.json(readSpending(c.var.db, { period, per, by, compare }, filter));
  },
);
