import { useCallback, useEffect, useRef } from 'react';

/**
 * For a page that opens something with an answer it waits for: tells whether that comes late. `ask`
 * gives a function that says whether nothing else was asked for, or opened or closed with a call of
 * `forget`, since. An answer is late as well once the page is left.
 */
export function useLateGuard() {
  const turn = useRef(0);
  const forget = useCallback(() => {
    turn.current += 1;
  }, []);
  useEffect(() => forget, [forget]);
  const ask = useCallback(() => {
    forget();
    const asked = turn.current;
    return () => turn.current === asked;
  }, [forget]);
  return { ask, forget };
}
