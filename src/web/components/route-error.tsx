import { useRouter } from '@tanstack/react-router';
import { ErrorState } from './states';

/** Shown when a route fails to load or render. Retrying runs the route's loaders again. */
export function RouteError() {
  const router = useRouter();
  return <ErrorState onRetry={() => router.invalidate()} />;
}
