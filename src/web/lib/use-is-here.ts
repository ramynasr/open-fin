import { useCallback, useEffect, useRef } from 'react';

/**
 * Tells later on whether the component is still on the page, for an answer that would otherwise be
 * shown to nobody.
 */
export function useIsHere(): () => boolean {
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  return useCallback(() => isHere.current, []);
}
