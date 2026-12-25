import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowRight, CircleCheck } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { TransferSide, TransferSuggestion } from '@/shared/transfers';
import { Money } from '@/web/components/money';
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

/** Pairs that look like two sides of one move, for the owner to link or turn down. */
export function TransfersPage() {
  const suggestions = useQuery(suggestionsQuery());
  const listRef = useRef<HTMLUListElement>(null);
  const items = suggestions.data?.items ?? [];

  // The button that was pressed goes with its row, so the row that takes its place gets the focus.
  const pressed = useRef<number | null>(null);
  const shown = items.map(keyOf).join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the rows change, not on each render
  useEffect(() => {
    if (pressed.current === null) return;
    const buttons = listRef.current?.querySelectorAll<HTMLElement>('[data-link-pair]');
    const next = buttons?.[Math.min(pressed.current, buttons.length - 1)];
    (next ?? document.getElementById('all-transactions'))?.focus();
    pressed.current = null;
  }, [shown]);

  return (
    <PageShell
      title="Suggested transfers"
      description="The same amount left one of your accounts and reached another within five days. Link the two if it was one move, so that neither counts as income or spending."
      actions={
        <Link id="all-transactions" to="/transactions" className={linkStyle}>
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
        <EmptyState
          icon={CircleCheck}
          title="No pairs left to check"
          description="You can also link two transactions yourself: select both in the list and choose “Link as transfer” under More."
        />
      ) : (
        <div className="space-y-3">
          <ul ref={listRef} aria-label="Suggested transfers" className="space-y-3">
            {items.map((pair, index) => (
              <Pair
                key={keyOf(pair)}
                pair={pair}
                onPress={() => {
                  pressed.current = index;
                }}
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

function Pair({ pair, onPress }: { pair: TransferSuggestion; onPress: () => void }) {
  const accounts = useReference().data?.accounts ?? [];
  const link = useLinkLines();
  const reject = useRejectPair();
  const accountOf = ({ accountId }: TransferSide) => accounts.find(({ id }) => id === accountId);
  const { out, in: into } = pair;
  const isBusy = link.isPending || reject.isPending;
  const [from, to] = [accountOf(out)?.name ?? '', accountOf(into)?.name ?? ''];
  const name = `${from} to ${to}, ${formatDate(out.date)}`;
  return (
    <li
      aria-label={name}
      className="grid items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-4 py-3 md:grid-cols-[7rem_1fr_auto]"
    >
      <span className="text-lg font-semibold">
        <Money amount={into.amount} currency={accountOf(into)?.currency ?? 'CAD'} sign="never" />
      </span>
      <div className="grid min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-3">
        <Side side={out} account={from} />
        <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
        <Side side={into} account={to} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          data-link-pair
          size="sm"
          aria-label={`Link ${name}`}
          disabled={isBusy}
          focusableWhenDisabled
          onClick={() => link.mutate({ lineIds: [out.id, into.id], onSaved: onPress })}
        >
          Link
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Not a transfer: ${name}`}
          disabled={isBusy}
          focusableWhenDisabled
          onClick={() =>
            reject.mutate({ pair: { outLineId: out.id, inLineId: into.id }, onSaved: onPress })
          }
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
