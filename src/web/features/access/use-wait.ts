import { useEffect, useState } from 'react';
import { waitDetails } from '@/shared/access';
import { ApiError } from '@/web/lib/api';

/** How long the server looks at no password after this answer. */
export const waitAfter = (error: unknown): number =>
  waitDetails.safeParse(error instanceof ApiError ? error.details : null).data?.waitSeconds ?? 0;

/**
 * Counts down the seconds of a wait, to 0 when it is over. Null without one. It only tells: that no
 * password is looked at meanwhile is up to the server.
 */
export function useWait() {
  const [until, setUntil] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const isWaiting = left !== null && left > 0;
  useEffect(() => {
    if (!isWaiting) return;
    // By the clock, as a page in the background is not told of every second.
    const timer = setInterval(
      () => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000))),
      1000,
    );
    return () => clearInterval(timer);
  }, [isWaiting, until]);
  /** Begins one of this many seconds, or forgets the last one. */
  function start(seconds: number) {
    setUntil(Date.now() + seconds * 1000);
    setLeft(seconds || null);
  }
  return { left, isWaiting, start };
}
