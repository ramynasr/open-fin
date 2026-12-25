import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Ellipsis } from 'lucide-react';
import { type ReactNode, useEffect, useEffectEvent, useId, useRef } from 'react';
import { type Filter, filterToParams } from '@/shared/filters';
import type { Usage } from '@/shared/records';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';

type ControlProps = { id: string; 'aria-describedby': string; 'aria-invalid': boolean };

interface FieldProps {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** A control that names itself, such as a picker, or a function that ties one to its label. */
  children: ReactNode | ((control: ControlProps) => ReactNode);
}

/** A control in a form with its label, a hint, and what is wrong with it. */
export function Field({ label, hint, error, children }: FieldProps) {
  const id = useId();
  const noteId = `${id}note`;
  const isTied = typeof children === 'function';
  return (
    <div className="min-w-0 space-y-1.5">
      {isTied ? (
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
      ) : (
        <div aria-hidden className="font-medium">
          {label}
        </div>
      )}
      {isTied
        ? children({ id, 'aria-describedby': noteId, 'aria-invalid': Boolean(error) })
        : children}
      <div id={noteId} className="space-y-1 text-xs text-muted-foreground empty:hidden">
        {error && (
          <div role="alert" className="text-destructive">
            {error}
          </div>
        )}
        {hint && <div>{hint}</div>}
      </div>
    </div>
  );
}

const plural = (count: number, one: string, many = `${one}s`) =>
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

/** The button at the end of a row, with what can be done to its record. */
export function RowMenu({
  name,
  autoFocus = false,
  children,
}: {
  name: string;
  /** Takes the focus as it appears, for a row that was made anew in another place. */
  autoFocus?: boolean;
  children: ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  // The focus was lost with the old row, or is still in the dialog that moved it, which is fading
  // out. When the owner unfolds this row later, it is on something else in the page.
  const takesFocus = useEffectEvent(() => {
    const { activeElement } = document;
    return (
      autoFocus && (activeElement === document.body || activeElement?.closest('[role=dialog]'))
    );
  });
  useEffect(() => {
    if (takesFocus()) button.current?.focus();
  }, []);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={button}
            variant="ghost"
            size="icon"
            className="max-md:size-10"
            aria-label={`Actions for ${name}`}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 max-md:[&_[role=menuitem]]:min-h-10">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const Dot = ({ color, className }: { color: string; className?: string }) => (
  <span
    aria-hidden
    className={cn('size-2.5 shrink-0 rounded-full', className)}
    style={{ backgroundColor: color }}
  />
);
