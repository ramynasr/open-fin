import { Hono } from 'hono';
import { z } from 'zod';
import { compareQuery } from '../../../shared/comparison.ts';
import { detailQuery } from '../../../shared/detail.ts';
import { type Filter, filterQuery } from '../../../shared/filters.ts';
import { idSchema } from '../../../shared/ids.ts';
import { exportLayouts } from '../../../shared/report-table.ts';
import { drillQuery, pageQuery, type ReportConfig, reportQuery } from '../../../shared/reports.ts';
import { savedReportCreate, savedReportUpdate } from '../../../shared/saved-reports.ts';
import { summaryQuery } from '../../../shared/summary.ts';
import { validate } from '../../lib/validate.ts';
import {
  createSavedReport,
  deleteSavedReport,
  listSavedReports,
  updateSavedReport,
} from './saved.ts';
import { exportReport, readDetail, readReport, readReportLines, readSummary } from './service.ts';

/** Takes what the report is about out of a query, and leaves the rest. */
function split<Query extends ReportConfig>(query: Query) {
  const { type, by, level, bucket, refunds, excluded, ...rest } = query;
  return { config: { type, by, level, bucket, refunds, excluded }, rest };
}

/** Without dates a report also counts what is still to come, which no other dates can be set beside. */
const hasDates = ({ compare, dates }: Filter & z.infer<typeof compareQuery>) => !compare || !!dates;
const datesMissing = {
  message: 'Give the dates of the report too, such as date=recent-1-month, or date=all',
  path: ['date'],
};

const reportRequest = reportQuery.and(compareQuery).and(filterQuery).refine(hasDates, datesMissing);
const exportQuery = compareQuery.extend({ layout: z.enum(exportLayouts) });
const exportRequest = reportQuery.and(exportQuery).and(filterQuery).refine(hasDates, datesMissing);
const param = validate('param', z.object({ id: idSchema }));

export const reportsRoutes = new Hono()
  .get('/', validate('query', reportRequest), (c) => {
    const { config, rest } = split(c.req.valid('query'));
    const { compare, ...filter } = rest;
    return c.json(readReport(c.var.db, config, filter, compare));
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
  .get('/summary', validate('query', summaryQuery), (c) =>
    c.json(readSummary(c.var.db, c.req.valid('query'))),
  )
  .get('/export', validate('query', exportRequest), (c) => {
    const { config, rest } = split(c.req.valid('query'));
    const { layout, compare, ...filter } = rest;
    const { name, text } = exportReport(c.var.db, config, filter, layout, compare);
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
