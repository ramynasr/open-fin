import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Ellipsis } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
} from 'react';
import { type Filter, filterToParams } from '@/shared/filters';
import type { Usage } from '@/shared/records';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-CA')} ${count === 1 ? one : many}`;

/** How often a record is used, as a link to the transactions that use it. */
export function UsageLink({
  name,
  count,
  filter,
}: {
  name: string;
  count: number;
  filter: Filter;
}) {
  if (count === 0) return <span className="text-muted-foreground">0</span>;
  return (
    <Link
      to="/transactions"
      // The register knows these params; see src/shared/filters.ts.
      search={filterToParams(filter) as never}
      aria-label={`${plural(count, 'transaction')} with ${name}`}
      className="rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {count.toLocaleString('en-CA')}
    </Link>
  );
}

const usageNames: Record<keyof Usage, [one: string, many?: string]> = {
  transactions: ['transaction'],
  payees: ['payee'],
  rules: ['rule'],
  trackers: ['tracker'],
  planned: ['item in the plan', 'items in the plan'],
  recurring: ['recurring item'],
  refunds: ['expected refund'],
  savedFilters: ['saved filter'],
  savedReports: ['saved report'],
  notifications: ['notification setting'],
};
const list = new Intl.ListFormat('en-CA', { type: 'conjunction' });

/** For example "Used by 12 transactions, 1 rule and 2 trackers." */
export function describeUsage(usage: Usage): string {
  const parts = Object.entries(usageNames)
    .map(([key, names]) => ({ count: usage[key as keyof Usage], names }))
    .filter(({ count }) => count > 0)
    .map(({ count, names: [one, many] }) => plural(count, one, many));
  return parts.length > 0 ? `Used by ${list.format(parts)}.` : 'Nothing uses it.';
}

const IsBusy = createContext(false);

/** The button at the end of a row, with what can be done to its record: a `RowAction` for each. */
export function RowMenu({
  name,
  autoFocus = false,
  onAutoFocus,
  isBusy = false,
  shortcut,
  id,
  children,
}: {
  name: string;
  /**
   * Opens the menu of the active row, for a table whose `keyHelp` says so. It is then no Tab stop, and
   * the focus goes back afterwards to where it was: to the table after the key, or else to the button.
   */
  shortcut?: string;
  /**
   * Takes the focus once this is true, or as the row appears, when the row that had it is gone. For
   * a record that was put elsewhere, or that others were merged into.
   */
  autoFocus?: boolean;
  /** `autoFocus` has done its work. Make it false, or the row takes the focus when it is back later. */
  onAutoFocus?: () => void;
  /** While the rows are out of date after a change, nothing can be done to them. */
  isBusy?: boolean;
  /** Of the button. */
  id?: string;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // The focus was lost with the old row, or is still in the dialog that changed it, which is fading
  // out. When the owner unfolds this row later, it is on something else in the page.
  const takeFocus = useEffectEvent(() => {
    const { activeElement } = document;
    if (activeElement === document.body || activeElement?.closest('[role$=dialog]')) {
      button.current?.focus();
    }
    onAutoFocus?.();
  });
  useEffect(() => {
    if (autoFocus) takeFocus();
  }, [autoFocus]);

  const openedFrom = useRef<HTMLElement>(null);
  /** The key leaves the focus on the table, whose keys go on working once the menu is closed again. */
  const noteOpener = () => {
    const table = button.current?.closest('table') ?? null;
    openedFrom.current = document.activeElement === table ? table : null;
  };
  const menu = useRef<HTMLElement>(null);
  /**
   * Only while nothing else has the focus: the menu fades out, and by the time it is gone a dialog
   * that it opened may have it, or the menu of another row, which would close without it.
   */
  const backToOpener = () => {
    const { activeElement } = document;
    const isFree = activeElement === document.body || menu.current?.contains(activeElement);
    return isFree && !document.querySelector('[role$=dialog]') ? openedFrom.current : false;
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id={id}
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon"
            className="max-md:size-10"
            aria-label={`Actions for ${name}`}
            {...(shortcut && {
              onClick: noteOpener,
              tabIndex: -1,
              'aria-keyshortcuts': shortcut,
              title: `Actions (${shortcut})`,
            })}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // Kept once it is gone, as that is when it is asked for.
        ref={(element) => {
          if (element) menu.current = element;
        }}
        finalFocus={shortcut ? backToOpener : undefined}
        className="w-56 max-md:[&_[role=menuitem]]:min-h-10"
      >
        <IsBusy value={isBusy}>{children}</IsBusy>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const RowAction = ({ disabled, ...props }: ComponentProps<typeof DropdownMenuItem>) => (
  <DropdownMenuItem {...props} disabled={useContext(IsBusy) || disabled} />
);

export const Dot = ({ color, className }: { color: string; className?: string }) => (
  <span
    aria-hidden
    className={cn('size-2.5 shrink-0 rounded-full', className)}
    style={{ backgroundColor: color }}
  />
);
