import { useQueryErrorResetBoundary } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { ErrorState } from './states';

/** Shown when a route fails to load or render. Retrying runs its loaders and failed queries. */
export function RouteError() {
  const router = useRouter();
  const { reset } = useQueryErrorResetBoundary();
  return (
    <ErrorState
      onRetry={() => {
        reset();
        router.invalidate();
      }}
    />
  );
}
