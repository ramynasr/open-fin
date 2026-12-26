import { useLayoutEffect, useState } from 'react';
import { useSonner } from 'sonner';
import { Toaster } from '@/web/components/ui/sonner';

const EDGE = 16;
/** Between a message and the bar under it. */
const GAP = 8;
/** What sonner leaves between messages. */
const STEP = 14;

/**
 * How far from the bottom of the window a message has to be, in pixels, to cover none of these
 * bars. One that leaves no room above it is covered: a message has to be in the window.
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
    const hasRoom = top - GAP - height >= 0;
    if (isInWindow && hasRoom && top < to && bottom > from) offset = windowHeight - top + GAP;
  }
  return offset;
}

/**
 * How high the messages are when they are spread, which they are under the mouse. It also counts when
 * they are stacked: else pointing at them would move them away from the mouse.
 */
export function spreadHeight(messages: Iterable<HTMLElement>): number {
  // In a stack, sonner gives each the height of the one in front and keeps its own here.
  const heightOf = (message: HTMLElement) =>
    Number.parseFloat(message.style.getPropertyValue('--initial-height')) || message.offsetHeight;
  return [...messages].reduce((sum, message) => sum + heightOf(message) + STEP, 0);
}

function measure(): number {
  const bars = [...document.querySelectorAll('[data-bottom-bar]')];
  return bottomClearOf(
    bars.map((bar) => bar.getBoundingClientRect()).filter((bar) => bar.height > 0),
    spreadHeight(document.querySelectorAll('[data-sonner-toast][data-visible=true]')),
    window.innerHeight,
  );
}

/**
 * Shows what `toast` of sonner says, at the bottom of the window. A bar with buttons that can be
 * there too, such as the foot of a dialog or a menu that opens from one, has the attribute
 * `data-bottom-bar`: messages stay above it.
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

  // The bars keep clear of the lower edge of the phone themselves. Without one, the message has to.
  const clear = { bottom: `max(${bottom}px, calc(var(--safe-bottom) + ${EDGE}px))` };
  // A wide window has them at its right, 24 px from the edge.
  const wide = { ...clear, right: `max(24px, calc(var(--safe-right) + ${EDGE}px))` };
  return <Toaster offset={wide} mobileOffset={clear} />;
}
