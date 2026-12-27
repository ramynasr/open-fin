import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileInput, Plus, Wallet } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import {
  type Account,
  type AccountGroup,
  availableCredit,
  type ListedAccount,
} from '@/shared/accounts';
import { Sparkline } from '@/web/components/charts/sparkline';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { MoveHandle } from '@/web/components/move-handle';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Label } from '@/web/components/ui/label';
import { Switch } from '@/web/components/ui/switch';
import { useAccountDialogs } from './account-dialogs';
import { AccountFormDialog } from './account-form';
import { AccountMenu } from './account-menu';
import { ImportReminder } from './import-notes';
import { describeAccount, kindLabels } from './labels';
import { accountsQuery, useReorder } from './queries';
import { useKeptFocus } from './use-kept-focus';

const noGroups: AccountGroup[] = [];

export function AccountsPage() {
  const [showHidden, setShowHidden] = useState(false);
  const list = useQuery(accountsQuery(showHidden));
  const { data, error, isPlaceholderData } = list;
  const [form, setForm] = useState({ key: 0, open: false });
  const [announcement, setAnnouncement] = useState('');
  const { groups, hold, place, save } = useReorder(data?.groups ?? noGroups);
  const navigate = useNavigate();
  const switchId = useId();

  const hiddenCount = data?.hiddenCount ?? 0;
  const rows = useMemo(() => groups.flatMap(({ accounts }) => accounts), [groups]);
  const box = useRef<HTMLElement>(null);
  // The table goes with the last account.
  const restingPlace = () => box.current?.querySelector<HTMLElement>('[role=grid]') ?? box.current;
  const keepsFocus = useKeptFocus(rows, restingPlace);
  const { ask, dialogs } = useAccountDialogs({ restingPlace });
  const addButton = useRef<HTMLButtonElement>(null);

  function renderActions(account: ListedAccount) {
    const group = groups.find(({ kind }) => kind === account.kind)?.accounts ?? [];
    const position = group.indexOf(account);
    const placeAt = (to: number) => {
      // A row of another group is not found in this one.
      if (to === -1 || to === position) return;
      const others = group.filter(({ id }) => id !== account.id);
      place(
        account.kind,
        others.toSpliced(to, 0, account).map(({ id }) => id),
      );
      setAnnouncement(
        `${account.name} is now ${to + 1} of ${group.length} in ${kindLabels[account.kind]}`,
      );
    };
    return (
      // Side by side they fit the column, also as high as a finger needs them.
      <span className="flex justify-end max-md:w-22 sm:pointer-coarse:w-auto sm:pointer-coarse:*:w-8 sm:pointer-coarse:*:min-w-8">
        {group.length > 1 && (
          <MoveHandle
            name={account.name}
            position={position}
            count={group.length}
            onPlace={placeAt}
            onPlaceAt={(rowId) => placeAt(group.findIndex(({ id }) => id === rowId))}
            onSave={() => save(account.kind)}
            onGrab={() => {
              const putBack = hold(account.kind);
              return () => {
                putBack();
                setAnnouncement(`${account.name} is back in its place`);
              };
            }}
          />
        )}
        <AccountMenu account={account} onAsk={ask} />
      </span>
    );
  }

  // The actions know the place of each account, so the columns change with the groups.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const columns = useMemo(
    (): DataColumn<ListedAccount>[] => [
      { id: 'name', header: 'Account', cell: (account) => <NameCell account={account} /> },
      {
        id: 'trend',
        header: 'Last 90 days',
        width: 110,
        cell: ({ trend }) => <Trend values={trend} />,
      },
      {
        id: 'balance',
        header: 'Balance',
        numeric: true,
        cell: (account) => (
          <>
            <Money amount={account.balance} currency={account.currency} className="font-semibold" />
            <CreditLeft account={account} />
            <LeftByGoals account={account} />
          </>
        ),
      },
      { id: 'actions', header: 'Actions', width: 84, align: 'end', cell: renderActions },
    ],
    [groups],
  );

  const add = (
    <Button ref={addButton} onClick={() => setForm({ key: form.key + 1, open: true })}>
      <Plus />
      Add account
    </Button>
  );

  return (
    <PageShell
      title="Accounts"
      description="What you hold and what you owe, account by account."
      actions={
        rows.length > 0 && (
          <>
            <Link to="/settings/import" className={buttonVariants({ variant: 'outline' })}>
              <FileInput />
              Import
            </Link>
            {add}
          </>
        )
      }
    >
      <section
        ref={box}
        tabIndex={-1}
        aria-label="Your accounts"
        className="outline-none"
        {...keepsFocus}
      >
        <FailedRefresh of={[list]} />
        <DataTable
          label="Accounts"
          rows={rows}
          columns={columns}
          getRowId={({ id }) => id}
          getRowLabel={({ name }) => name}
          density="comfortable"
          // Every account shows at once, so the page scrolls and not the table.
          className="max-h-none overscroll-auto"
          stale={isPlaceholderData}
          // That every account is hidden is no answer to a look at the hidden ones.
          loading={list.isPending || (isPlaceholderData && rows.length === 0)}
          error={
            error &&
            !data && (
              <ErrorState
                title="Your accounts could not load"
                error={error}
                onRetry={() => void list.refetch()}
              />
            )
          }
          empty={
            <EmptyState
              icon={Wallet}
              title={hiddenCount > 0 ? 'Every account is closed or hidden' : 'No accounts yet'}
              description={
                hiddenCount > 0
                  ? 'Turn on the switch above to see them, or add another one.'
                  : 'Add your chequing account first, then your cards, savings and loans.'
              }
              action={add}
            />
          }
          getSection={({ kind }) => ({
            key: kind,
            label: <GroupHeading group={groups.find((group) => group.kind === kind)} />,
          })}
          onRowActivate={({ id: accountId }) =>
            void navigate({ to: '/accounts/$accountId', params: { accountId } })
          }
          renderCard={(account) => (
            <AccountCard account={account} actions={renderActions(account)} />
          )}
          toolbar={
            (hiddenCount > 0 || showHidden) && (
              <div className="flex min-h-8 items-center gap-2">
                <Switch id={switchId} checked={showHidden} onCheckedChange={setShowHidden} />
                <Label htmlFor={switchId}>Show closed and hidden ({hiddenCount})</Label>
              </div>
            )
          }
        />
      </section>
      <output className="sr-only">{announcement}</output>
      <AccountFormDialog
        key={form.key}
        open={form.open}
        onOpenChange={(open) => setForm({ ...form, open })}
        // Another button by then, when this was the first account.
        finalFocus={() => addButton.current}
      />
      {dialogs}
    </PageShell>
  );
}

function GroupHeading({ group }: { group?: AccountGroup }) {
  if (!group) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-4 py-1">
      <span className="mr-auto">{kindLabels[group.kind]}</span>
      {group.subtotals.map(({ currency, balance }) => (
        <Money key={currency} amount={balance} currency={currency} className="text-foreground" />
      ))}
    </span>
  );
}

function NameLink({ account: { id, name, closed, hidden } }: { account: Account }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Link
        to="/accounts/$accountId"
        params={{ accountId: id }}
        className="tap-text truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {name}
      </Link>
      {closed && <Badge variant="secondary">Closed</Badge>}
      {hidden && <Badge variant="outline">Hidden</Badge>}
    </span>
  );
}

function NameCell({ account }: { account: Account }) {
  return (
    <div className="py-1">
      <NameLink account={account} />
      <span className="block truncate text-xs text-muted-foreground">
        {describeAccount(account)}
      </span>
      <ImportReminder account={account} />
    </div>
  );
}

function CreditLeft({ account }: { account: Account }) {
  const { creditLimit, currency } = account;
  const left = availableCredit(account);
  if (creditLimit === null || left === null) return null;
  return (
    <span className="block whitespace-normal text-xs text-muted-foreground">
      <Money amount={left} currency={currency} className="text-foreground" /> of{' '}
      <Money amount={creditLimit} currency={currency} /> left
    </span>
  );
}

function LeftByGoals({ account: { setAside, available, currency } }: { account: Account }) {
  if (setAside === 0) return null;
  return (
    <span className="block whitespace-normal text-xs text-muted-foreground">
      <Money amount={available} currency={currency} className="text-foreground" /> available
    </span>
  );
}

function Trend({ values }: { values: readonly (number | null)[] }) {
  return (
    <span className="block h-7">
      <Sparkline label="Balance over the last 90 days" values={values} />
    </span>
  );
}

function AccountCard({ account, actions }: { account: ListedAccount; actions: React.ReactNode }) {
  const { balance, currency, trend } = account;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-3">
        <NameLink account={account} />
        <Money amount={balance} currency={currency} className="ml-auto font-semibold" />
      </div>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 text-xs text-muted-foreground">
          <p className="truncate">{describeAccount(account)}</p>
          <CreditLeft account={account} />
          <ImportReminder account={account} />
          <LeftByGoals account={account} />
        </div>
        <span className="w-16 shrink-0">
          <Trend values={trend} />
        </span>
        {actions}
      </div>
    </div>
  );
}
