import { Link } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { type ReactNode, type Ref, useEffect, useRef } from 'react';
import { filterToParams } from '@/shared/filters';
import { buttonVariants } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetTitle } from '@/web/components/ui/sheet';
import { useTransactionEditor } from '@/web/features/transactions/use-transaction-editor';
import { formatDate } from '@/web/lib/date-text';

interface DaySheetProps<T> {
  /** What is open. The panel is closed while it is null. */
  open: T | null;
  /** Tells one day from another. */
  keyOf: (open: T) => string;
  onClose: () => void;
  /** Where the focus goes when the panel closes; see `useDayOpener`. */
  finalFocus: () => HTMLElement | null;
  children: (shown: T, tools: DayTools) => ReactNode;
}

/** What a day needs to open its transactions. */
export interface DayTools {
  /** For `DayTitle`, which takes the focus when a transaction leaves the day. */
  titleRef: Ref<HTMLHeadingElement>;
  onOpenTransaction: (id: string, from: Element) => void;
}

/**
 * A panel at the side for one day. While a transaction is open from it, the panel stays, even when
 * the day has passed since: what was typed would be lost with it.
 */
export function DaySheet<T>({ open, keyOf, onClose, finalFocus, children }: DaySheetProps<T>) {
  // What was open stays in the panel while it slides out.
  const last = useRef<T | null>(null);
  if (open !== null) last.current = open;
  const title = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const editor = useTransactionEditor({
    finalFocus: () => (isThere(opener.current) ? opener.current : title.current),
  });
  const { forget } = editor;
  const shown = open === null ? null : keyOf(open);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a transaction asked for from one day has no place on another, nor after closing
  useEffect(() => forget, [shown, forget]);
  useEffect(() => {
    // A transaction can leave the day with the new figures, and take its focused button with it.
    if (!opener.current || opener.current.isConnected) return;
    opener.current = null;
    if (document.activeElement === document.body) title.current?.focus();
  });
  return (
    <Sheet open={open !== null || editor.isOpen} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <SheetContent
        finalFocus={finalFocus}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
      >
        {last.current !== null &&
          children(last.current, {
            titleRef: title,
            onOpenTransaction: (id, from) => {
              opener.current = from;
              editor.open(id);
            },
          })}
        {editor.dialog}
      </SheetContent>
    </Sheet>
  );
}

export const DayTitle = ({ date, titleRef }: Pick<DayTools, 'titleRef'> & { date: string }) => (
  <SheetTitle ref={titleRef} tabIndex={-1} className="outline-none">
    {formatDate(date)}
  </SheetTitle>
);

const isThere = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected;

/**
 * For the text that takes the focus when what had it is gone, such as what opened a day. Tab skips it.
 * With several on the page, `place` tells them apart.
 */
export const restProps = (place = '') => ({ tabIndex: -1, 'data-rest': place });

export const findRest = (within: Element | null, selector = '[data-rest]') =>
  within?.querySelector<HTMLElement>(selector) ?? null;

/**
 * Brings the focus back to what opened a day, unless a link did, or it went with the last event of
 * the day: then to the text in `whole` with `restProps` of the same place, or else to the first.
 */
export function useDayOpener(place?: string) {
  const whole = useRef<HTMLDivElement>(null);
  // It is no longer known by the time the panel has closed.
  const last = useRef(place);
  if (place !== undefined) last.current = place;
  const opener = useRef<Element | null>(null);
  return {
    whole,
    /** Call it before a day opens, with what was pressed: Safari does not give that the focus. */
    remember: (from = document.activeElement) => {
      opener.current = from === document.body ? null : from;
    },
    finalFocus: () =>
      isThere(opener.current)
        ? opener.current
        : (findRest(whole.current, `[data-rest="${last.current}"]`) ?? findRest(whole.current)),
  };
}

/** The foot of a panel: leads to exactly the transactions of a day in these accounts, or in all. */
export function RegisterLink({ date, accountIds }: { date: string; accountIds?: string[] }) {
  return (
    <div className="border-t bg-muted/50 px-5 py-3">
      <Link
        to="/transactions"
        // The register keeps its filter under the same names.
        search={
          filterToParams({ accountIds, dates: { kind: 'fixed', from: date, to: date } }) as never
        }
        className={buttonVariants({ variant: 'outline' })}
      >
        Open in Transactions <ArrowUpRight aria-hidden />
      </Link>
    </div>
  );
}
