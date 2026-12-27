import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, Plus, SearchX } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { type Goal, type GoalEntry, setAsideBy } from '@/shared/goals';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh, FirstLoad } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { focusPage } from '../accounts/use-kept-focus';
import { GoalBadge, kindTexts, linkState, Outlook } from './goal-text';
import { GoalProgress, ShortNote } from './goals-page';
import { goalQuery } from './queries';
import { type AskGoal, GoalMenu, useGoalDialogs } from './use-goal-dialogs';

/** Give it the goal as its `key`. */
export function GoalPage({ goalId }: { goalId: string }) {
  const found = useQuery(goalQuery(goalId));
  const { data, error } = found;
  const navigate = useNavigate();
  const { ask, dialogs } = useGoalDialogs(async () => {
    await navigate({ to: '/goals' });
    focusPage();
  });

  const status = error instanceof ApiError ? error.status : null;
  // An id that is not one gets a 400, which to the owner is the same.
  const isMissing = status === 404 || (status === 400 && !data);
  if (!data || isMissing) {
    return (
      <PageShell title="Goal">
        {isMissing ? (
          <EmptyState
            icon={SearchX}
            title="No such goal"
            description="It may have been deleted."
            action={
              <Link to="/goals" className={buttonVariants()}>
                See your goals
              </Link>
            }
          />
        ) : (
          <FirstLoad of={[found]} title="The goal could not load" label="Loading the goal" />
        )}
      </PageShell>
    );
  }

  const { goal, entries } = data;
  return (
    <PageShell
      title={goal.name}
      description={goal.notes ?? undefined}
      actions={
        <>
          <Link to="/goals" className={buttonVariants({ variant: 'ghost' })}>
            <ArrowLeft />
            All goals
          </Link>
          {goal.status === 'active' && (
            <Button onClick={() => ask({ name: 'contribute', goal })}>
              <Plus />
              Contribute
            </Button>
          )}
          <GoalMenu goal={goal} onAsk={ask} />
        </>
      }
    >
      <FailedRefresh of={[found]} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem] lg:items-start">
        <div className="min-w-0 space-y-4">
          <Progress goal={goal} />
          <Ledger goal={goal} entries={entries} onAsk={ask} />
        </div>
        <Accounts goal={goal} />
      </div>
      {dialogs}
    </PageShell>
  );
}

const box = 'min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-5';

function Progress({ goal }: { goal: Goal }) {
  const { currency, saved, spent, setAside, left, thisMonth } = goal;
  const figure = (amount: number) => <Money amount={amount} currency={currency} />;
  return (
    <section aria-label="Progress" className={box}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <GoalBadge goal={goal} />
        <p className="text-muted-foreground">
          <Outlook goal={goal} />
        </p>
      </div>
      <GoalProgress goal={goal} />
      <ShortNote goal={goal} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
        <Fact label="Saved">{figure(saved)}</Fact>
        <Fact label="Still to save">{figure(left)}</Fact>
        <Fact label="Set aside now">{figure(setAside)}</Fact>
        <Fact label="Spent on it">{figure(spent)}</Fact>
      </dl>
      {goal.status === 'active' && (
        <p className="text-muted-foreground">
          This month: {figure(thisMonth.contributed)} of {figure(thisMonth.due)} set aside
          {thisMonth.released > 0 && <>, and {figure(thisMonth.released)} taken back</>}.
        </p>
      )}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-lg font-semibold">{children}</dd>
    </div>
  );
}

function Accounts({ goal: { accounts, currency } }: { goal: Goal }) {
  const names = useReference().data?.accounts;
  const row = (label: string, amount: number) => (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        <Money amount={amount} currency={currency} />
      </dd>
    </div>
  );
  return (
    <section aria-label="Where the money is" className={box}>
      <h2 className="text-base">Where the money is</h2>
      {accounts.length === 0 ? (
        <p className="text-muted-foreground">
          In no account. Choose one with Edit, or when you contribute.
        </p>
      ) : (
        <ul className="space-y-4">
          {accounts.map(({ accountId, setAside, balance, available }) => (
            <li key={accountId} className="space-y-1">
              <Link
                to="/accounts/$accountId"
                params={{ accountId }}
                className="tap-text rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {names?.find(({ id }) => id === accountId)?.name ?? 'Unknown account'}
              </Link>
              <dl className="space-y-1">
                {row('Set aside for this goal', setAside)}
                {row('Balance', balance)}
                {row('Available', available)}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {accounts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Available is the balance without what all your goals have set aside.
        </p>
      )}
    </section>
  );
}

function Ledger({ goal, entries, onAsk }: { goal: Goal; entries: GoalEntry[]; onAsk: AskGoal }) {
  const { currency } = goal;
  const accounts = useReference().data?.accounts;
  const columns = useMemo((): DataColumn<GoalEntry>[] => {
    const nameOf = (entry: GoalEntry) => accounts?.find(({ id }) => id === entry.accountId)?.name;
    return [
      {
        id: 'date',
        header: 'Date',
        width: 120,
        value: ({ date }) => date,
        cell: ({ date }) => formatDate(date),
        sortDescFirst: true,
      },
      {
        id: 'what',
        header: 'What',
        value: ({ kind }) => kindTexts[kind],
        cell: (entry) => <What entry={entry} currency={currency} />,
      },
      { id: 'account', header: 'Account', width: 160, value: nameOf },
      {
        id: 'amount',
        header: 'Amount',
        numeric: true,
        width: 130,
        value: setAsideBy,
        cell: (entry) => <Money amount={setAsideBy(entry)} currency={currency} sign="always" />,
      },
    ];
  }, [accounts, currency]);
  const canChange = goal.status !== 'archived';
  return (
    <DataTable
      label="Contributions and withdrawals"
      rows={entries}
      columns={columns}
      getRowId={({ id }) => id}
      getRowLabel={({ kind, date }) => `${kindTexts[kind]}, ${formatDate(date)}`}
      defaultSort={{ id: 'date', desc: true }}
      density="comfortable"
      keyHelp={canChange ? 'Enter changes or deletes an entry.' : undefined}
      onRowActivate={canChange ? (entry) => onAsk({ name: 'entry', goal, entry }) : undefined}
      renderCard={(entry) => (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <What entry={entry} currency={currency} />
            <span className="block truncate text-xs text-muted-foreground">
              {formatDate(entry.date)} · {accounts?.find(({ id }) => id === entry.accountId)?.name}
            </span>
          </div>
          <Money amount={setAsideBy(entry)} currency={currency} sign="always" />
        </div>
      )}
      empty={
        <p className="rounded-xl border border-dashed border-input/60 px-5 py-6 text-muted-foreground">
          Nothing is set aside yet. What you contribute and withdraw is listed here.
        </p>
      }
    />
  );
}

interface WhatProps {
  entry: GoalEntry;
  currency: Goal['currency'];
}

function What({ entry: { kind, notes, transaction }, currency }: WhatProps) {
  const state = transaction && linkState(transaction, currency);
  const more = [
    // The end of the line may be cut off, so what is wrong with it comes early.
    transaction &&
      `With ${transaction.payee ?? 'a transaction'}${state ? ` (${state})` : ''}, ${formatDate(transaction.date)}`,
    notes,
  ];
  return (
    <>
      <span className="block truncate">{kindTexts[kind]}</span>
      <span className="block truncate text-xs text-muted-foreground empty:hidden">
        {more.filter(Boolean).join(' · ')}
      </span>
    </>
  );
}
