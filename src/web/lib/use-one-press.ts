import { useRef } from 'react';

/**
 * Holds back a second press in the same moment. A mutation says only a moment later that it has begun,
 * and until that is drawn another press would send everything again.
 *
 * `press` calls what a press does, unless one is at work. It is at work until what it returned is done
 * and drawn, so return the promise of `handleSubmit`. From then on `isPending` of the mutation counts.
 */
export function useOnePress() {
  const isAtWork = useRef(false);
  // A mutation tells the page in a timer. It was set by now, so it comes before this one.
  const finish = () =>
    setTimeout(() => {
      isAtWork.current = false;
    });
  return {
    isAtWork: () => isAtWork.current,
    press(run: () => unknown) {
      if (isAtWork.current) return;
      isAtWork.current = true;
      let work: unknown;
      try {
        work = run();
      } catch (error) {
        finish();
        // Like an error in any other handler, and not as a promise that nobody waits for.
        throw error;
      }
      void Promise.resolve(work).finally(finish);
    },
  };
}
