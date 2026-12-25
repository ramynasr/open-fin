import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowRight, CircleCheck } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { defaultCurrency, formatMoney } from '@/shared/money';
import type { AccountRef } from '@/shared/reference';
import type { TransferSide, TransferSuggestion } from '@/shared/transfers';
import { Money, useAmountsHidden } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { suggestionsQuery, useLinkLines, useRejectPair } from './api';

// Without `cn` the border of the base style, which cannot be seen, wins in light mode.
const linkStyle = cn(buttonVariants({ variant: 'outline' }));

/** Leads to the suggestions, while there are any. */
export function SuggestedTransfersLink() {
  const count = useQuery(suggestionsQuery()).data?.count;
  if (!count) return null;
  return (
    <Link to="/transactions/transfers" className={linkStyle}>
      Suggested transfers <Badge>{count.toLocaleString('en-CA')}</Badge>
    </Link>
  );
}

const keyOf = ({ out, in: into }: TransferSuggestion) => `${out.id} ${into.id}`;

/** In milliseconds. The second press of a double click has come by then. */
const settleTime = 600;

/**
 * Whether a button in a list may act. It may not while a request is on its way, nor just after the
 * rows moved, when a press was meant for the row that was there before.
 */
function usePressGuard(rows: string) {
  const [isLocked, setLocked] = useState(false);
  // Known at once, also to a second press before the buttons are drawn again.
  const locked = useRef(false);
  const isSending = useRef(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const settle = useCallback(() => {
    locked.current = true;
    setLocked(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (isSending.current) return;
      locked.current = false;
      setLocked(false);
    }, settleTime);
  }, []);

  const shown = useRef(rows);
  useLayoutEffect(() => {
    if (shown.current !== '' && shown.current !== rows) settle();
    shown.current = rows;
  }, [rows, settle]);

  return {
    isLocked,
    /** Runs `send` unless it is locked. `send` calls `done` when the list shows the result. */
    press(send: (done: () => void) => void) {
      if (locked.current) return;
      isSending.current = true;
      locked.current = true;
      setLocked(true);
      send(() => {
        isSending.current = false;
        settle();
      });
    },
  };
}

/** Pairs that look like two sides of one move, for the owner to link or turn down. */
export function TransfersPage() {
  const suggestions = useQuery(suggestionsQuery());
  const accounts = useReference().data?.accounts ?? [];
  const link = useLinkLines();
  const reject = useRejectPair();
  const listRef = useRef<HTMLUListElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const items = suggestions.data?.items ?? [];
  const keys = items.map(keyOf);
  const shown = keys.join();
  const { isLocked, press } = usePressGuard(shown);

  // The button that was pressed goes with its row. The row that takes its place gets the focus, and
  // not a button in it, which another press of the same key would set off.
  const nextFocus = useRef<{ place: number } | { key: string } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the rows change, not on each render
  useEffect(() => {
    const next = nextFocus.current;
    if (!next) return;
    nextFocus.current = null;
    const place = 'key' in next ? keys.indexOf(next.key) : Math.min(next.place, keys.length - 1);
    const row = listRef.current?.children[place] as HTMLElement | undefined;
    const target = row ?? emptyRef.current;
    target?.focus();
    // On leaving a message, that gives the focus back to the button it came from, but only once.
    if (document.activeElement !== target) target?.focus();
  }, [shown]);

  function act(pair: TransferSuggestion, name: string, isTransfer: boolean) {
    const { out, in: into } = pair;
    press((done) => {
      nextFocus.current = { place: keys.indexOf(keyOf(pair)) };
      const onUndo = () => {
        nextFocus.current = { key: keyOf(pair) };
      };
      const callbacks = {
        onSettled: done,
        onError: () => {
          nextFocus.current = null;
        },
      };
      if (isTransfer) link.mutate({ lineIds: [out.id, into.id], name, onUndo }, callbacks);
      else {
        const ids = { outLineId: out.id, inLineId: into.id };
        reject.mutate({ pair: ids, name, onUndo }, callbacks);
      }
    });
  }

  return (
    <PageShell
      title="Suggested transfers"
      description="The same amount left one of your accounts and reached another within five days. Link the two if it was one move, so that neither counts as income or spending."
      actions={
        <Link to="/transactions" className={linkStyle}>
          All transactions
        </Link>
      }
    >
      {suggestions.isPending ? (
        <LoadingState label="Loading suggestions" />
      ) : suggestions.isError ? (
        <ErrorState
          title="The suggestions could not load"
          description={suggestions.error.message}
          onRetry={() => void suggestions.refetch()}
        />
      ) : items.length === 0 ? (
        <div ref={emptyRef} tabIndex={-1} className={focusStyle}>
          <EmptyState
            icon={CircleCheck}
            title="No pairs left to check"
            description="You can also link two transactions yourself: select both in the list and choose “Link as transfer” under More."
          />
        </div>
      ) : (
        <div className="space-y-3">
          <ul ref={listRef} aria-label="Suggested transfers" className="space-y-3">
            {items.map((pair) => (
              <Pair
                key={keyOf(pair)}
                pair={pair}
                accounts={accounts}
                isLocked={isLocked}
                onDecide={(name, isTransfer) => act(pair, name, isTransfer)}
              />
            ))}
          </ul>
          {suggestions.data.count > items.length && (
            <p className="text-muted-foreground">
              These are the latest {items.length} of{' '}
              {suggestions.data.count.toLocaleString('en-CA')}. More follow as you go through them.
            </p>
          )}
        </div>
      )}
    </PageShell>
  );
}

const focusStyle = 'rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50';

interface PairProps {
  pair: TransferSuggestion;
  accounts: AccountRef[];
  isLocked: boolean;
  /** Gets the name of the pair, for the message. */
  onDecide: (name: string, isTransfer: boolean) => void;
}

function Pair({ pair: { out, in: into }, accounts, isLocked, onDecide }: PairProps) {
  const accountOf = ({ accountId }: TransferSide) => accounts.find(({ id }) => id === accountId);
  const [from, to] = [accountOf(out)?.name ?? '', accountOf(into)?.name ?? ''];
  const currency = accountOf(into)?.currency ?? defaultCurrency;
  const isHidden = useAmountsHidden();
  const amount = isHidden ? 'Hidden amount' : formatMoney(into.amount, currency, { sign: 'never' });
  const name = `${amount} from ${from} to ${to}, ${formatDate(out.date)}`;
  return (
    <li
      aria-label={name}
      tabIndex={-1}
      className={cn(
        'grid items-center gap-x-6 gap-y-3 border bg-card px-4 py-3 md:grid-cols-[7rem_1fr_auto]',
        focusStyle,
      )}
    >
      <span className="text-lg font-semibold">
        <Money amount={into.amount} currency={currency} sign="never" />
      </span>
      <div className="grid min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-3">
        <Side side={out} account={from} />
        <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
        <Side side={into} account={to} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="data-disabled:opacity-50"
          aria-label={`Link ${name}`}
          disabled={isLocked}
          focusableWhenDisabled
          onClick={() => onDecide(name, true)}
        >
          Link
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="data-disabled:opacity-50"
          aria-label={`Not a transfer: ${name}`}
          disabled={isLocked}
          focusableWhenDisabled
          onClick={() => onDecide(name, false)}
        >
          Not a transfer
        </Button>
      </div>
    </li>
  );
}

const Side = ({ side, account }: { side: TransferSide; account: string }) => (
  <div className="min-w-0">
    <div className="truncate font-medium">{account}</div>
    <div className="truncate text-xs text-muted-foreground">
      {formatDate(side.date)}
      {side.name && `, ${side.name}`}
    </div>
  </div>
);
