import { LoadingState } from './states';

/**
 * In place of the whole app until the server has answered once. Only then is it known whether to ask
 * for the password. An answer is usually there before this can be seen.
 */
export function Opening() {
  return (
    <div className="mx-auto max-w-3xl animate-in p-6 fade-in fill-mode-backwards delay-500">
      <LoadingState label="Loading Open Fin" />
    </div>
  );
}
