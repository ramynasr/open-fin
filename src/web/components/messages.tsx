import { useLayoutEffect, useState } from 'react';
import { useSonner } from 'sonner';
import { Toaster } from '@/web/components/ui/sonner';

const EDGE = 16;
/** Between a message and the bar under it. */
const GAP = 8;
/** What sonner leaves between messages, which peek out this far when they are stacked. */
const STEP = 14;

/**
 * How far from the bottom of the window a message has to be, in pixels, to cover none of these
 * bars.
 */
export function bottomClearOf(
  bars: readonly { top: number; bottom: number }[],
  height: number,
  windowHeight: number,
): number {
  let offset = EDGE;
  for (const { top, bottom } of bars.toSorted((a, b) => b.bottom - a.bottom)) {
    const isInWindow = top < windowHeight && bottom > 0;
    const [from, to] = [windowHeight - offset - height, windowHeight - offset];
    if (isInWindow && top < to && bottom > from) offset = windowHeight - top + GAP;
  }
  return offset;
}

function measure(): number {
  const messages = [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')];
  const heights = messages.map(({ offsetHeight }) => offsetHeight);
  const isSpread = messages.some(({ dataset }) => dataset.expanded === 'true');
  const height = isSpread
    ? heights.reduce((sum, one) => sum + one + STEP, 0)
    : Math.max(0, ...heights) + STEP * Math.max(0, messages.length - 1);
  const bars = [...document.querySelectorAll('[data-bottom-bar]')];
  return bottomClearOf(
    bars.map((bar) => bar.getBoundingClientRect()).filter((bar) => bar.height > 0),
    height,
    window.innerHeight,
  );
}

/**
 * Shows what `toast` of sonner says, at the bottom of the window. A bar with buttons that can be
 * there too, such as the foot of a dialog, has the attribute `data-bottom-bar`: messages stay above
 * it.
 */
export function Messages() {
  const isShown = useSonner().toasts.length > 0;
  const [bottom, setBottom] = useState(EDGE);

  // Bars come, go, grow, scroll and slide, so this looks again as long as there is a message.
  useLayoutEffect(() => {
    if (!isShown) return;
    let frame = 0;
    const follow = () => {
      setBottom(measure());
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [isShown]);

  return <Toaster offset={{ bottom }} mobileOffset={{ bottom }} />;
}
