import { extname } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { accountsRoutes } from './features/accounts/routes.ts';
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

/** Every feature router is mounted here once. Features add endpoints in their own routes.ts. */
const api = new Hono()
  .get('/health', (c) => c.json({ status: 'ok' as const }))
  .route('/reference', referenceRoutes)
  .route('/accounts', accountsRoutes)
  .route('/categories', categoriesRoutes)
  .route('/tags', tagsRoutes)
  .route('/payees', payeesRoutes)
  .route('/transactions', transactionsRoutes)
  .route('/transfers', transfersRoutes)
  .route('/imports', importsRoutes)
  .route('/rules', rulesRoutes)
  .route('/reports', reportsRoutes)
  .route('/spending', spendingRoutes)
  .route('/trackers', trackersRoutes)
  .route('/overview', overviewRoutes)
  .route('/sync', syncRoutes)
  .route('/recurring', recurringRoutes)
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
  /** Folder holding the built web app. Left out in development, where Vite serves it. */
  webRoot?: string;
}

export function createApp({ webRoot }: AppOptions = {}) {
  const app = new Hono().route('/', routes);

  if (webRoot) {
    app.use(serveStatic({ root: webRoot }));
    const page = serveStatic({ root: webRoot, path: 'index.html' });
    app.get('*', (c, next) => {
      const { path } = c.req;
      const isClientRoute = !path.startsWith('/api/') && extname(path) === '';
      return isClientRoute ? page(c, next) : next();
    });
  }

  app.notFound((c) =>
    c.json(
      { error: { code: 'not_found', message: `No endpoint at ${c.req.method} ${c.req.path}` } },
      404,
    ),
  );
  app.onError((error, c) => {
    console.error(error);
    return c.json(
      { error: { code: 'internal', message: 'Something went wrong on the server' } },
      500,
    );
  });
  return app;
}
