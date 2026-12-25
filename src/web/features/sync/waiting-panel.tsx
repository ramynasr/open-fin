import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SearchX } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { LinkUpdate, SyncLink, WaitingRows } from '@/shared/sync';
import { Money } from '@/web/components/money';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { Switch } from '@/web/components/ui/switch';
import { formatDate } from '@/web/lib/date-text';
import type { DialogProps } from '../records/changes';
import { findNextAction } from './connection-card';
import { Outdated } from './outdated';
import { connectionsQuery, isGone, plural, useUpdateLink, waitingQuery } from './queries';
import { SignChoice } from './sign-choice';

const ROWS_SHOWN = 50;
type WaitingRow = WaitingRows['rows'][number];

/** What waits for one account. The first time, the owner says whether it is right. */
export function WaitingPanel({ link, open, onOpenChange }: DialogProps & { link: SyncLink }) {
  const { data, error, isFetching, refetch } = useQuery({
    ...waitingQuery(link.id),
    enabled: open,
  });
  const client = useQueryClient();
  const isMissing = isGone(error);
  useEffect(() => {
    // The page behind this still shows it.
    if (isMissing) void client.invalidateQueries({ queryKey: connectionsQuery.queryKey });
  }, [client, isMissing]);
  const update = useUpdateLink(link.id);
  const isUnanswered = data?.signs.some(({ isInverted }) => isInverted === null);
  // The button that opened this goes once nothing is left to check, and the focus should not go with it.
  const isOpenerGone = useRef(false);
  const agree = () =>
    update.mutate(
      { checkedFor: data?.reading },
      {
        onSuccess: ({ links }) => {
          const now = links.find(({ id }) => id === link.id);
          isOpenerGone.current = !now?.needsCheck && !now?.waiting;
          onOpenChange(false);
          toast.success(`${link.name} is checked`);
        },
      },
    );
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        finalFocus={() => (isOpenerGone.current ? findNextAction(link.id) : null)}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        <div className="space-y-1 border-b px-5 py-4 pr-12">
          <SheetTitle>{link.name}</SheetTitle>
          <SheetDescription>
            {isMissing
              ? 'No longer connected'
              : `${plural(link.waiting, 'row')} waiting for ${link.account?.name}`}
          </SheetDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {isMissing ? (
            <EmptyState
              icon={SearchX}
              title="No such account at the bank"
              description="Its connection was deleted in the meantime, with the rows that waited."
            />
          ) : data ? (
            <>
              {error && (
                <Outdated onRetry={() => void refetch()}>
                  These rows could not refresh, so they may be out of date.
                </Outdated>
              )}
              <FromBefore {...data} />
              <Balances
                {...data}
                isSaving={update.isPending}
                onInvert={(invertBalance) => update.mutate({ invertBalance })}
              />
              {data.needsCheck && data.signs.length > 0 && (
                <Signs
                  {...data}
                  onAnswer={(amounts) => update.mutate({ amounts })}
                  asked={update.isPending ? update.variables.amounts : undefined}
                />
              )}
              <Rows {...data} />
            </>
          ) : error ? (
            <ErrorState title="These rows could not load" onRetry={() => void refetch()} />
          ) : (
            <LoadingState />
          )}
        </div>
        {data?.needsCheck && !isMissing && (
          <div data-bottom-bar className="space-y-3 border-t bg-muted/50 px-5 py-3">
            <p>
              {isUnanswered
                ? 'First say above how your bank writes money out. Open Fin cannot know, and would mix up what you spend and what you earn.'
                : `Is all this right${data.signs.length > 0 ? ', with money out below zero' : ''}? Once you agree, these rows go to ${link.account?.name}, and what later syncs bring follows by itself. What is there already is not added twice.`}
            </p>
            {/* A change to the switch has to be seen before anyone can agree with it. */}
            <Button
              disabled={isUnanswered || update.isPending || isFetching || error !== null}
              onClick={agree}
            >
              These are right
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** What an earlier provider sent, and what becomes of it once the owner agrees with the present one. */
function FromBefore({ rows, needsCheck, replacesFrom, replaced }: WaitingRows) {
  const old = rows.filter(({ from }) => from !== null);
  if (old.length === 0 || !needsCheck) return null;
  const stay = old.length - replaced;
  return (
    <p>
      {plural(old.length, 'row')} came from {old[0]?.from} before you linked again.{' '}
      {replaced > 0
        ? `The new provider sent ${replacesFrom === null ? 'some of them' : `the days from ${formatDate(replacesFrom)} on`} too. If you agree with it, ${plural(replaced, 'old row')} will be dropped${stay > 0 ? `, and ${stay.toLocaleString('en-CA')} older ${stay === 1 ? 'one stays' : 'ones stay'}` : ''}.`
        : replacesFrom === null
          ? 'They stay until the new provider has sent the same days in full. If you agree with it, its rows then take their place.'
          : 'They are older than anything the new provider sent, so they stay.'}
    </p>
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

type Sign = WaitingRows['signs'][number];

/** Asks how the bank writes money out. Two hosts can do it in two ways. */
function Signs({
  signs,
  rows,
  asked,
  onAnswer,
}: {
  signs: Sign[];
  rows: WaitingRow[];
  /** The answer that is being saved. */
  asked: LinkUpdate['amounts'];
  onAnswer: (answer: NonNullable<LinkUpdate['amounts']>) => void;
}) {
  return (
    <section aria-label="Money in and out" className="space-y-3">
      <h3 className="font-medium">How does your bank write money out?</h3>
      {signs.map(({ host, isInverted }) => (
        <div key={host} className="space-y-2">
          <p className="text-muted-foreground">
            {signs.length > 1 && `From ${host}: `}
            {isInverted === null
              ? whatToLookFor(rowsOf(rows, host))
              : 'The amounts below are as Open Fin adds them. Money out should be below zero.'}
          </p>
          <SignChoice
            label={`How your bank writes money out${signs.length > 1 ? `, from ${host}` : ''}`}
            isInverted={asked?.host === host ? asked.isInverted : isInverted}
            onChange={(answer) => onAnswer({ host, isInverted: answer })}
          />
        </div>
      ))}
    </section>
  );
}

/** The rows of the present host do not name it. */
const rowsOf = (rows: WaitingRow[], host: string) => {
  const isOld = rows.some(({ from }) => from === host);
  return rows.filter(({ from }) => from === (isOld ? host : null));
};

/** There can be only money in among the first rows, and then no purchase to look for. */
function whatToLookFor(rows: WaitingRow[]): string {
  const amounts = rows.map(({ amount }) => amount).filter((amount) => amount !== 0);
  const isBelow = amounts.every((amount) => amount < 0);
  if (!isBelow && amounts.some((amount) => amount < 0)) {
    return 'Look for a purchase below. The amounts are as your bank sent them.';
  }
  const what =
    amounts.length === 1
      ? `The amount below has ${isBelow ? 'a' : 'no'} minus, as your bank sent it. If it is`
      : `All amounts below have ${isBelow ? 'a' : 'no'} minus, as your bank sent them. If they are`;
  const [out, into] = isBelow
    ? ['With a minus', 'Without a minus']
    : ['Without a minus', 'With a minus'];
  return `${what} money out, such as a purchase, choose “${out}”. If ${amounts.length === 1 ? 'it is' : 'they are'} money in, such as pay, choose “${into}”.`;
}

function Rows({ rows, currency, signs }: Pick<WaitingRows, 'rows' | 'currency' | 'signs'>) {
  const [present] = signs.filter(({ host }) => rows.every(({ from }) => from !== host));
  /** Nothing looks like money in or out before the owner said which it is. */
  const isKnown = ({ from }: WaitingRow) =>
    (from ? signs.find(({ host }) => host === from) : present)?.isInverted !== null;
  const [showsAll, setShowsAll] = useState(false);
  if (rows.length === 0) return <p className="text-muted-foreground">No transactions wait.</p>;
  const shown = showsAll ? rows : rows.slice(0, ROWS_SHOWN);
  return (
    <section aria-label="Transactions" className="space-y-2">
      <h3 className="font-medium">Transactions</h3>
      <ul className="divide-y">
        {shown.map((row, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a row that changed can be in the list twice
          <Row key={index} row={row} currency={currency} isSignKnown={isKnown(row)} />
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

function Row({
  row,
  currency,
  isSignKnown,
}: {
  row: WaitingRow;
  currency: WaitingRows['currency'];
  isSignKnown: boolean;
}) {
  const { date, description, payee, pending, amount, from } = row;
  return (
    <li className="flex items-baseline gap-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate">{payee ?? description}</div>
        <div className="truncate text-xs text-muted-foreground">
          {formatDate(date)}
          {payee && ` · ${description}`}
        </div>
        {from && <div className="truncate text-xs text-muted-foreground">From {from}</div>}
      </div>
      {pending && <Badge variant="outline">Pending</Badge>}
      <Money amount={amount} currency={currency} tone={isSignKnown ? 'direction' : 'plain'} />
    </li>
  );
}
