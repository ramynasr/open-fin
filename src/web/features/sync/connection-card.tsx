import { ChevronRight, RefreshCw, TriangleAlert } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { currencySchema } from '@/shared/money';
import type { SyncConnection, SyncLink, SyncRun } from '@/shared/sync';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { RowAction, RowMenu } from '../records/parts';
import {
  isRunning,
  outcomeOf,
  plural,
  useFindAccounts,
  useSettleOtherCurrency,
  useSettlePosted,
  useSettleVanished,
  useSync,
} from './queries';

const moment = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
export const formatMoment = (time: string) => moment.format(new Date(time));

export type Ask = (
  dialog: { name: 'relink' | 'delete' } | { name: 'map' | 'waiting' | 'amounts'; linkId: string },
) => void;

const statusText = { active: 'Connected', needs_relink: 'Needs a new link', paused: 'Paused' };

type Props = {
  connection: SyncConnection;
  /** The host, told apart from other connections to the same one. */
  name: string;
  ask: Ask;
};

const actionsId = (linkId: string) => `actions-${linkId}`;
/** The first thing to do with an account at the bank besides checking its rows. */
export const findNextAction = (linkId: string) =>
  document
    .getElementById(actionsId(linkId))
    ?.querySelector<HTMLElement>('button:not([data-check])') ?? null;

/** One connection: its state, the accounts at the bank and what earlier syncs did. */
export function ConnectionCard({ connection, name, ask }: Props) {
  const { status, links, runs, budget, lastSyncedAt } = connection;
  const card = useRef<HTMLElement>(null);
  const sync = useSync(connection);
  const findAccounts = useFindAccounts(connection);
  const isSyncing = sync.isPending || isRunning(connection);
  const isMapped = links.some(({ account }) => account !== null);
  return (
    <section
      ref={card}
      tabIndex={-1}
      aria-label={name}
      className="rounded-xl border bg-card outline-none"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-4 sm:px-5">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base break-all">{name}</h2>
            <Badge variant={status === 'active' ? 'secondary' : 'destructive'}>
              {statusText[status]}
            </Badge>
          </div>
          <p className="text-muted-foreground">
            {lastSyncedAt ? `Last synced ${formatMoment(lastSyncedAt)}` : 'Not synced yet'}
          </p>
          <Budget budget={budget} />
        </div>
        <div className="flex items-center gap-2">
          <Button
            className="max-md:h-10"
            disabled={isSyncing || !isMapped || budget.left === 0}
            // It goes off as it is pressed, and the focus stays on it.
            focusableWhenDisabled
            onClick={() => sync.mutate()}
          >
            <RefreshCw aria-hidden />
            {isSyncing ? 'Syncing…' : 'Sync now'}
          </Button>
          <RowMenu name={name}>
            <RowAction
              disabled={findAccounts.isPending || budget.left === 0}
              onClick={() => findAccounts.mutate()}
            >
              Look for new accounts
            </RowAction>
            <RowAction onClick={() => ask({ name: 'relink' })}>Link again…</RowAction>
            <RowAction variant="destructive" onClick={() => ask({ name: 'delete' })}>
              Delete…
            </RowAction>
          </RowMenu>
        </div>
      </div>
      <Trouble
        connection={connection}
        ask={ask}
        retry={
          <Button
            variant="outline"
            disabled={isSyncing || budget.left === 0}
            onClick={() => {
              // This button goes with the error, and the focus should not go with it.
              card.current?.focus();
              if (isMapped) sync.mutate();
              else findAccounts.mutate();
            }}
          >
            Try again
          </Button>
        }
      />
      {!isMapped && links.length > 0 && (
        <p className="border-t px-4 py-3 sm:px-5">
          Choose where the transactions of each account go. Then you can sync.
        </p>
      )}
      <ul aria-label="Accounts at the bank" className="divide-y border-t">
        {links.map((link) => (
          <LinkRow key={link.id} link={link} ask={ask} />
        ))}
      </ul>
      {runs.length > 0 && (
        <details className="group border-t">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5">
            <ChevronRight aria-hidden className="size-4 group-open:rotate-90" />
            History
          </summary>
          <ul aria-label="Earlier syncs" className="space-y-3 px-4 pb-4 sm:px-5">
            {runs.map((run) => (
              <RunItem key={run.id} run={run} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Budget({ budget: { left, limit, freeAt } }: Pick<SyncConnection, 'budget'>) {
  if (left > 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {left} of {limit} requests left. Each comes back a day after it is used.
      </p>
    );
  }
  return (
    <p className="text-xs">
      All {limit} requests are used up. The daily sync goes on
      {/* The time ends with a full stop of its own: “11:25 a.m.” */}
      {freeAt ? `, and you can sync again from ${formatMoment(freeAt)}` : '.'}
    </p>
  );
}

/** What the owner has to do before the next sync can work. */
function Trouble({
  connection: { status, host, lastError, runs },
  ask,
  retry,
}: {
  connection: SyncConnection;
  ask: Ask;
  retry: ReactNode;
}) {
  const mustSignIn = runs[0]?.errors.some(({ code }) => code === 'reauth');
  if (status !== 'needs_relink' && !lastError) return null;
  return (
    <div role="alert" className="flex gap-3 border-t px-4 py-3 sm:px-5">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0 space-y-2">
        <p className="break-words">{lastError}</p>
        {status !== 'needs_relink' && mustSignIn && (
          <p>
            Sign in to your bank again at{' '}
            <a
              href={`https://${host}`}
              target="_blank"
              rel="noreferrer"
              className="tap-text underline underline-offset-4"
            >
              {host}
            </a>
            , then try again here.
          </p>
        )}
        {status === 'needs_relink' ? (
          <Button onClick={() => ask({ name: 'relink' })}>Link again…</Button>
        ) : (
          retry
        )}
      </div>
    </div>
  );
}

const isSupported = ({ currency }: SyncLink) => currency === 'CAD' || currency === 'USD';

/** Pending transactions that the owner has worked on, so a sync does not remove them by itself. */
function Vanished({ link: { id, currency, vanished } }: { link: SyncLink }) {
  const { mutate, isPending } = useSettleVanished(id);
  const isOne = vanished.length === 1;
  return (
    <YourCall
      title="No longer at the bank"
      rows={vanished}
      currency={currency}
      actions={{ remove: 'Remove', keep: 'Keep' }}
      disabled={isPending}
      onDecide={(transactionId, action) => mutate({ transactionId, action })}
    >
      Your bank no longer has {isOne ? 'this pending transaction' : 'these'}. You have worked on{' '}
      {isOne ? 'it' : 'them'}, so you decide.
    </YourCall>
  );
}

/** What the bank charged after all. Nothing says for sure that it is what the owner deleted. */
function Posted({ link: { id, currency, posted } }: { link: SyncLink }) {
  const { mutate, isPending } = useSettlePosted(id);
  const isOne = posted.length === 1;
  return (
    <YourCall
      title="Posted after you deleted it"
      rows={posted}
      currency={currency}
      actions={{ add: 'Add', leave: 'Leave deleted' }}
      disabled={isPending}
      onDecide={(transactionId, action) => mutate({ transactionId, action })}
    >
      You deleted {isOne ? 'this' : 'these'} while {isOne ? 'it was' : 'they were'} pending, and
      your bank has posted {isOne ? 'it' : 'them'} since. {isOne ? 'It counts' : 'They count'}{' '}
      nowhere until you decide.
    </YourCall>
  );
}

/** What the bank sent for a transaction that is in another currency now, where it was not applied. */
function OtherCurrency({ link: { id, currency, account, otherCurrency } }: { link: SyncLink }) {
  const { mutate, isPending } = useSettleOtherCurrency(id);
  const isOne = otherCurrency.length === 1;
  return (
    <YourCall
      title="Moved to another currency"
      rows={otherCurrency}
      currency={currency}
      actions={{ add: 'Add', leave: 'Leave out' }}
      disabled={isPending}
      onDecide={(transactionId, action) => mutate({ transactionId, action })}
    >
      Your bank posted or corrected {isOne ? 'this' : 'these'} for {account?.name}, but you moved
      the
      {isOne ? ' transaction' : ' transactions'} to an account in another currency. Nothing was
      changed there. Add {isOne ? 'it' : 'them'} here only if {isOne ? 'it is' : 'they are'}{' '}
      something else.
    </YourCall>
  );
}

/** Transactions about which only the owner can decide, each with two answers. */
function YourCall<Action extends string>({
  title,
  rows,
  currency,
  actions,
  disabled,
  onDecide,
  children,
}: {
  title: string;
  rows: SyncLink['vanished'];
  currency: string | null;
  actions: Record<Action, string>;
  disabled: boolean;
  onDecide: (transactionId: string, action: Action) => void;
  children: ReactNode;
}) {
  const { data: known } = currencySchema.safeParse(currency);
  return (
    <section aria-label={title} className="basis-full space-y-2">
      <p>{children}</p>
      <ul className="divide-y">
        {rows.map(({ id, name, date, amount }) => (
          <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
            <div className="min-w-0 flex-1 basis-40">
              <div className="break-words">{name || 'No name'}</div>
              <div className="text-xs text-muted-foreground">{formatDate(date)}</div>
            </div>
            {known && <Money amount={amount} currency={known} tone="direction" />}
            <div className="flex gap-2">
              {(Object.entries(actions) as [Action, string][]).map(([action, label]) => (
                <Button
                  key={action}
                  variant="outline"
                  className="max-md:h-10"
                  disabled={disabled}
                  aria-label={`${label}: ${name || 'No name'} of ${formatDate(date)}`}
                  onClick={() => onDecide(id, action)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LinkRow({ link, ask }: { link: SyncLink; ask: Ask }) {
  const { id: linkId, name, institution, currency, account, problem, waiting, needsCheck } = link;
  const rows = plural(waiting, 'row');
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1 basis-56">
        <div className="font-medium break-words">{name}</div>
        <div className="text-xs break-words text-muted-foreground">
          {[institution, currency].filter(Boolean).join(' · ')}
        </div>
        <div className={account ? undefined : 'text-muted-foreground'}>
          {account ? `Goes to ${account.name}` : isSupported(link) ? 'Left out' : noCurrency}
        </div>
        {account && problem && (
          <p className="mt-1 flex gap-2">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
            {problem === 'currency'
              ? `Your bank says ${currency} now, and ${account.name} is in another currency. Nothing more is saved until you choose again.`
              : `This connection leads to another provider now, so this may be a different account. ${
                  needsCheck ? 'Check what came.' : 'Sync, then check what comes.'
                }`}
          </p>
        )}
      </div>
      {(isSupported(link) || account) && (
        <div id={actionsId(linkId)} className="flex flex-wrap gap-2">
          {(waiting > 0 || needsCheck) && (
            <Button
              data-check
              variant={needsCheck ? 'default' : 'outline'}
              className="max-md:h-10"
              aria-label={`${needsCheck ? 'Check' : 'See'} ${waiting > 0 ? rows : 'the balance'} of ${name}`}
              onClick={() => ask({ name: 'waiting', linkId })}
            >
              {needsCheck ? `Check ${waiting > 0 ? rows : 'the balance'}…` : `${rows} waiting`}
            </Button>
          )}
          {account && link.invertAmounts !== null && (
            <Button
              variant="outline"
              className="max-md:h-10"
              aria-label={`Change how the amounts of ${name} are read`}
              onClick={() => ask({ name: 'amounts', linkId })}
            >
              Amounts…
            </Button>
          )}
          <Button
            variant={problem === 'currency' ? 'default' : 'outline'}
            className="max-md:h-10"
            aria-label={`${account ? 'Change' : 'Choose'} the account for ${name}`}
            onClick={() => ask({ name: 'map', linkId })}
          >
            {account ? 'Change…' : 'Choose account…'}
          </Button>
        </div>
      )}
      {link.vanished.length > 0 && <Vanished link={link} />}
      {link.posted.length > 0 && <Posted link={link} />}
      {link.otherCurrency.length > 0 && <OtherCurrency link={link} />}
    </li>
  );
}
const noCurrency = 'Left out: Open Fin has no accounts in this currency';

const runText: Record<SyncRun['status'], string> = {
  running: 'Going on now',
  succeeded: 'Worked',
  partial: 'Worked for some accounts',
  failed: 'Failed',
};

function RunItem({ run }: { run: SyncRun }) {
  const { trigger, status, startedAt, requests, errors } = run;
  const outcome = outcomeOf(run);
  const facts = [
    trigger === 'daily' ? 'Daily' : 'By hand',
    ...(outcome.length === 0 && (status === 'succeeded' || status === 'partial')
      ? ['Nothing new']
      : outcome),
    plural(requests, 'request'),
  ];
  return (
    <li>
      <div className={status === 'failed' ? 'text-destructive' : undefined}>
        {runText[status]} · {formatMoment(startedAt)}
      </div>
      <div className="text-xs text-muted-foreground">{facts.filter(Boolean).join(' · ')}</div>
      {/* Two accounts can have the same problem. */}
      {[...new Set(errors.map(({ message }) => message))].map((message) => (
        <p key={message} className="text-xs break-words">
          {message}
        </p>
      ))}
    </li>
  );
}
