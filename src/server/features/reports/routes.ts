import { Hono } from 'hono';
import { z } from 'zod';
import { detailQuery } from '../../../shared/detail.ts';
import { filterQuery } from '../../../shared/filters.ts';
import { idSchema } from '../../../shared/ids.ts';
import { exportLayouts } from '../../../shared/report-table.ts';
import { drillQuery, pageQuery, type ReportConfig, reportQuery } from '../../../shared/reports.ts';
import { savedReportCreate, savedReportUpdate } from '../../../shared/saved-reports.ts';
import { validate } from '../../lib/validate.ts';
import {
  createSavedReport,
  deleteSavedReport,
  listSavedReports,
  updateSavedReport,
} from './saved.ts';
import { exportReport, readDetail, readReport, readReportLines } from './service.ts';

/** Takes what the report is about out of a query, and leaves the rest. */
function split<Query extends ReportConfig>(query: Query) {
  const { type, by, level, bucket, refunds, excluded, ...rest } = query;
  return { config: { type, by, level, bucket, refunds, excluded }, rest };
}

const exportQuery = z.object({ layout: z.enum(exportLayouts) });
const param = validate('param', z.object({ id: idSchema }));

export const reportsRoutes = new Hono()
  .get('/', validate('query', reportQuery.and(filterQuery)), (c) => {
    const { config, rest: filter } = split(c.req.valid('query'));
    return c.json(readReport(c.var.db, config, filter));
  })
  .get(
    '/lines',
    validate('query', reportQuery.and(drillQuery).and(pageQuery).and(filterQuery)),
    (c) => {
      const { config, rest } = split(c.req.valid('query'));
      const { currency, period, part, group, cursor, limit, ...filter } = rest;
      const drill = { currency, period, part, group };
      return c.json(readReportLines(c.var.db, config, filter, drill, { cursor, limit }));
    },
  )
  .get('/detail', validate('query', detailQuery.and(filterQuery)), (c) => {
    const { by, key, type, excluded, ...filter } = c.req.valid('query');
    return c.json(readDetail(c.var.db, { by, key, type, excluded }, filter));
  })
  .get('/export', validate('query', reportQuery.and(exportQuery).and(filterQuery)), (c) => {
    const { config, rest } = split(c.req.valid('query'));
    const { layout, ...filter } = rest;
    const { name, text } = exportReport(c.var.db, config, filter, layout);
    return c.body(text, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    });
  })
  .get('/saved', (c) => c.json(listSavedReports(c.var.db)))
  .post('/saved', validate('json', savedReportCreate), (c) =>
    c.json(createSavedReport(c.var.db, c.req.valid('json')), 201),
  )
  .patch('/saved/:id', param, validate('json', savedReportUpdate), (c) => {
    updateSavedReport(c.var.db, c.req.valid('param').id, c.req.valid('json'));
    return c.body(null, 204);
  })
  .delete('/saved/:id', param, (c) => {
    deleteSavedReport(c.var.db, c.req.valid('param').id);
    return c.body(null, 204);
  });
