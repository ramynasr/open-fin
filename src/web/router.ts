import { createRouter, type RouterHistory } from '@tanstack/react-router';
import { RouteError } from '@/web/components/route-error';
import { LoadingState } from '@/web/components/states';
import { searchParams } from '@/web/lib/search-params';
import { routeTree } from './routeTree.gen';

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    ...searchParams,
    defaultPreload: 'intent',
    scrollRestoration: true,
    defaultPendingComponent: LoadingState,
    defaultErrorComponent: RouteError,
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
