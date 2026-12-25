import { Hono } from 'hono';
import { calendarMonthQuery, projectionQuery } from '../../../shared/calendar.ts';
import { today } from '../../../shared/dates.ts';
import { validate } from '../../lib/validate.ts';
import { readMonth } from './month.ts';
import { readProjection } from './projection.ts';

export const calendarRoutes = new Hono()
  .get('/projection', validate('query', projectionQuery), (c) =>
    c.json(readProjection(c.var.db, c.req.valid('query'), today())),
  )
  .get('/month', validate('query', calendarMonthQuery), (c) =>
    c.json(readMonth(c.var.db, c.req.valid('query'), today())),
  );
