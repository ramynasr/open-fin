import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import type { SyncLink, SyncRow, WaitingRows } from '@/shared/sync';
import { Money } from '@/web/components/money';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { Switch } from '@/web/components/ui/switch';
import { formatDate } from '@/web/lib/date-text';
import type { DialogProps } from '../records/changes';
import { plural, useUpdateLink, waitingQuery } from './queries';

const ROWS_SHOWN = 50;

/** What waits for one account. The first time, the owner says whether it is right. */
export function WaitingPanel({ link, open, onOpenChange }: DialogProps & { link: SyncLink }) {
  const { data, isError, isFetching, refetch } = useQuery({
    ...waitingQuery(link.id),
    enabled: open,
  });
  const update = useUpdateLink(link.id);
  const agree = () =>
    update.mutate(
      { checkedFor: data?.reading },
      {
        onSuccess: () => {
          onOpenChange(false);
          toast.success(`${link.name} is checked`);
        },
      },
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <div className="space-y-1 border-b px-5 py-4 pr-12">
          <SheetTitle>{link.name}</SheetTitle>
          <SheetDescription>
            {plural(link.waiting, 'row')} waiting for {link.account?.name}
          </SheetDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {data ? (
            <>
              <Balances
                {...data}
                isSaving={update.isPending}
                onInvert={(invertBalance) => update.mutate({ invertBalance })}
              />
              <Rows rows={data.rows} currency={data.currency} />
            </>
          ) : isError ? (
            <ErrorState title="These rows could not load" onRetry={() => void refetch()} />
          ) : (
            <LoadingState />
          )}
        </div>
        {data?.needsCheck && (
          <div data-bottom-bar className="space-y-3 border-t bg-muted/50 px-5 py-3">
            <p>
              Is money out below zero, and money in above? Once you agree, later syncs of this
              account are trusted to be written the same way. If not, close this and import a file
              instead.
            </p>
            {/* A change to the switch has to be seen before anyone can agree with it. */}
            <Button disabled={update.isPending || isFetching} onClick={agree}>
              These are right
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Balances({
  balance,
  currency,
  invertBalance,
  isSaving,
  onInvert,
}: WaitingRows & { isSaving: boolean; onInvert: (invert: boolean) => void }) {
  const switchId = useId();
  if (!balance) return null;
  const { bank, local } = balance;
  return (
    <section aria-label="Balance" className="space-y-3">
      <h3 className="font-medium">Balance on {formatDate(balance.date)}</h3>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt>At the bank</dt>
        <dd className="text-right">
          <Money amount={bank} currency={currency} />
        </dd>
        <dt>In Open Fin</dt>
        <dd className="text-right">
          {local === null ? 'None yet' : <Money amount={local} currency={currency} />}
        </dd>
        {local !== null && (
          <>
            <dt className="text-muted-foreground">Difference</dt>
            <dd className="text-right text-muted-foreground">
              <Money amount={bank - local} currency={currency} sign="always" />
            </dd>
          </>
        )}
      </dl>
      <p className="text-xs text-muted-foreground">
        A difference is normal while rows wait. What you owe should be below zero, as on a card.
      </p>
      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={invertBalance}
          disabled={isSaving}
          onCheckedChange={onInvert}
        />
        <label htmlFor={switchId}>The bank shows what I owe without a minus</label>
      </div>
    </section>
  );
}

function Rows({ rows, currency }: Pick<WaitingRows, 'rows' | 'currency'>) {
  const [showsAll, setShowsAll] = useState(false);
  if (rows.length === 0) return <p className="text-muted-foreground">No transactions wait.</p>;
  const shown = showsAll ? rows : rows.slice(0, ROWS_SHOWN);
  return (
    <section aria-label="Transactions" className="space-y-2">
      <h3 className="font-medium">Transactions</h3>
      <ul className="divide-y">
        {shown.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a changed row is in the list twice
          <Row key={index} row={row} currency={currency} />
        ))}
      </ul>
      {shown.length < rows.length && (
        <Button variant="outline" onClick={() => setShowsAll(true)}>
          Show all {rows.length.toLocaleString('en-CA')}
        </Button>
      )}
    </section>
  );
}

function Row({ row, currency }: { row: SyncRow; currency: WaitingRows['currency'] }) {
  const { date, description, payee, pending, amount } = row;
  return (
    <li className="flex items-baseline gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate">{payee ?? description}</div>
        <div className="truncate text-xs text-muted-foreground">
          {formatDate(date)}
          {payee && ` · ${description}`}
        </div>
      </div>
      {pending && <Badge variant="outline">Pending</Badge>}
      <Money amount={amount} currency={currency} tone="direction" />
    </li>
  );
}
