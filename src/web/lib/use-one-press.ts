import { useMemo } from 'react';

/**
 * Holds back a second press in the same moment. A mutation says only a moment later that it has begun,
 * and until that is drawn another press would send everything again.
 *
 * `press` calls what a press does, unless one is at work. It is at work until what it returned is done
 * and drawn, so return the promise of `handleSubmit`. From then on `isPending` of the mutation counts.
 */
export function useOnePress() {
  return useMemo(() => {
    let isAtWork = false;
    return {
      isAtWork: () => isAtWork,
      press(run: () => unknown) {
        if (isAtWork) return;
        isAtWork = true;
        const work = (async () => run())();
        // A mutation tells the page in a timer. It was set by now, so it comes before this one.
        void work.finally(() =>
          setTimeout(() => {
            isAtWork = false;
          }),
        );
      },
    };
  }, []);
}
