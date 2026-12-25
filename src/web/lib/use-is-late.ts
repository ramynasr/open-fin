import { useEffect, useState } from 'react';

/** Longer than any answer should take, so that a person is told instead of left to wonder. */
const usualWait = 5000;

/** True once `isWaiting` has held for about five seconds, until it ends. */
export function useIsLate(isWaiting: boolean): boolean {
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => setIsLate(true), usualWait);
    return () => {
      clearTimeout(timer);
      setIsLate(false);
    };
  }, [isWaiting]);
  return isWaiting && isLate;
}
