import { Hono } from 'hono';
import type { Database } from '../db/client.ts';
import { today, todayHeader } from '../shared/dates.ts';
import { accessRoutes } from './features/access/routes.ts';
import { Access } from './features/access/service.ts';
import { accountsRoutes } from './features/accounts/routes.ts';
import { attachmentsRoutes } from './features/attachments/routes.ts';
import { calendarRoutes } from './features/calendar/routes.ts';
import { categoriesRoutes } from './features/categories/routes.ts';
import { dataRoutes } from './features/data/routes.ts';
import { goalsRoutes } from './features/goals/routes.ts';
import { importsRoutes } from './features/imports/routes.ts';
import { netWorthRoutes } from './features/net-worth/routes.ts';
import { notificationsRoutes } from './features/notifications/routes.ts';
import { overviewRoutes } from './features/overview/routes.ts';
import { payeesRoutes } from './features/payees/routes.ts';
import { planRoutes } from './features/plan/routes.ts';
import { recurringRoutes } from './features/recurring/routes.ts';
import { referenceRoutes } from './features/reference/routes.ts';
import { refundsRoutes } from './features/refunds/routes.ts';
import { reportsRoutes } from './features/reports/routes.ts';
import { rulesRoutes } from './features/rules/routes.ts';
import { spendingRoutes } from './features/spending/routes.ts';
import { syncRoutes } from './features/sync/routes.ts';
import { tagsRoutes } from './features/tags/routes.ts';
import { trackersRoutes } from './features/trackers/routes.ts';
import { transactionsRoutes } from './features/transactions/routes.ts';
import { transfersRoutes } from './features/transfers/routes.ts';
import { onlyCurrentData, tellChanges } from './lib/data-version.ts';
import { handleError } from './lib/errors.ts';
import { LiveDatabase } from './lib/live-db.ts';
import { onlyHosts, onlySameOrigin } from './lib/same-site.ts';
import { compressed, secured, webFiles } from './lib/serving.ts';

declare module 'hono' {
  interface ContextVariableMap {
    /** The open database. Handlers read it with `c.var.db`. */
    db: Database;
    /** What holds that database, for the few that need the file or replace it. */
    live: LiveDatabase;
    /** The password and who is signed in. */
    access: Access;
  }
}

/** Every feature router is mounted here once. Features add endpoints in their own routes.ts. */
const api = new Hono()
  .get('/health', (c) => c.json({ status: 'ok' as const }))
  .route('/access', accessRoutes)
  .route('/reference', referenceRoutes)
  .route('/accounts', accountsRoutes)
  .route('/categories', categoriesRoutes)
  .route('/tags', tagsRoutes)
  .route('/payees', payeesRoutes)
  .route('/transactions', transactionsRoutes)
  .route('/transfers', transfersRoutes)
  .route('/attachments', attachmentsRoutes)
  .route('/imports', importsRoutes)
  .route('/rules', rulesRoutes)
  .route('/reports', reportsRoutes)
  .route('/spending', spendingRoutes)
  .route('/trackers', trackersRoutes)
  .route('/overview', overviewRoutes)
  .route('/sync', syncRoutes)
  .route('/recurring', recurringRoutes)
  .route('/calendar', calendarRoutes)
  .route('/goals', goalsRoutes)
  .route('/plan', planRoutes)
  .route('/notifications', notificationsRoutes)
  .route('/data', dataRoutes)
  .route('/refunds', refundsRoutes)
  .route('/net-worth', netWorthRoutes);

const routes = new Hono().route('/api', api);

/** Type of the whole API, for the typed client in src/web/lib/api.ts. */
export type AppType = typeof routes;

export interface AppOptions {
  db: Database | LiveDatabase;
  /** Folder holding the built web app. Left out in development, where Vite serves it. */
  webRoot?: string;
  /** Made from the path of the database when left out. */
  access?: Access;
  /** Host names to answer to, besides this machine's own. */
  allowedHosts?: string[];
}

export function createApp({ db, webRoot, access, allowedHosts = [] }: AppOptions) {
  const live = db instanceof LiveDatabase ? db : new LiveDatabase(db);
  const { guard } = access ?? new Access(live.path);
  const app = new Hono().use(secured(webRoot), compressed, onlyHosts(allowedHosts), onlySameOrigin);

  // The files of the web app are for everyone, and hold no records. All that is not one of them, or its
  // page, comes after `guard`, wherever its address is.
  if (webRoot) {
    const { files, page } = webFiles(webRoot);
    app.use(files).get('*', page);
  }

  app
    .use(guard)
    .use((c, next) =>
      live.use((db) => {
        c.set('db', db);
        c.set('live', live);
        return next();
      }),
    )
    .use('/api/*', tellChanges, onlyCurrentData)
    .use('/api/*', async (c, next) => {
      await next();
      c.header(todayHeader, today());
    })
    .route('/', routes);

  app.notFound((c) =>
    c.json(
      { error: { code: 'not_found', message: `No endpoint at ${c.req.method} ${c.req.path}` } },
      404,
    ),
  );
  app.onError(handleError);
  return app;
}
