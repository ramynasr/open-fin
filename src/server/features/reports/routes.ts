import { Hono } from 'hono';
import { filterQuery } from '../../../shared/filters.ts';
import { drillQuery, pageQuery, reportQuery } from '../../../shared/reports.ts';
import { validate } from '../../lib/validate.ts';
import { readReport, readReportLines } from './service.ts';

export const reportsRoutes = new Hono()
  .get('/', validate('query', reportQuery.and(filterQuery)), (c) => {
    const { type, by, level, bucket, refunds, ...filter } = c.req.valid('query');
    return c.json(readReport(c.var.db, { type, by, level, bucket, refunds }, filter));
  })
  .get(
    '/lines',
    validate('query', reportQuery.and(drillQuery).and(pageQuery).and(filterQuery)),
    (c) => {
      const { type, by, level, bucket, refunds, ...rest } = c.req.valid('query');
      const { currency, period, part, group, cursor, limit, ...filter } = rest;
      return c.json(
        readReportLines(
          c.var.db,
          { type, by, level, bucket, refunds },
          filter,
          { currency, period, part, group },
          { cursor, limit },
        ),
      );
    },
  );
