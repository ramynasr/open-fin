import { useIsLate } from '@/web/lib/use-is-late';
import { ErrorState, LoadingState } from './states';

/**
 * In place of the whole app until the server has answered once. Only then is it known whether to ask
 * for the password. An answer is usually there before this can be seen. When none comes, it offers to
 * load the page anew and never the app, which is not for whoever is signed out.
 */
export function Opening() {
  const isLate = useIsLate(true);
  return (
    <div className="mx-auto max-w-3xl animate-in p-6 fade-in fill-mode-backwards delay-500">
      {isLate ? (
        <ErrorState
          title="Open Fin has not answered yet"
          onRetry={() => window.location.reload()}
        />
      ) : (
        <LoadingState label="Loading Open Fin" />
      )}
    </div>
  );
}
