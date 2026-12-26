import { Link, useNavigate } from '@tanstack/react-router';
import { cn } from 'cn';
import { type MouseEvent, type ReactNode, useRef } from 'react';
import { type NetWorthAccount, type NetWorthSection, netOf } from '@/shared/net-worth';
import { type DataColumn, DataTable, type DataTableHandle } from '@/web/components/data-table';
import { DeltaBadge } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { Switch } from '@/web/components/ui/switch';
import { describeAccount } from '@/web/features/accounts/labels';
import { formatDate } from '@/web/lib/date-text';
import { useCounted } from './queries';
import { useNetWorthChange } from './use-net-worth-change';

const goodWhen = { asset: 'up', debt: 'down' } as const;

/** Null when it had no part in the range at all. One that began in it, or was closed, had nothing then. */
const changeOf = ({ start, end }: NetWorthAccount) =>
  start === null && end === null ? null : (end ?? 0) - (start ?? 0);

/** Every account of a currency, with what it added at both ends of the range. */
export function NetWorthTable({ section }: { section: NetWorthSection }) {
  const { currency, range, points, accounts, partlySince } = section;
  const change = useNetWorthChange(currency, partlySince !== null);
  const navigate = useNavigate();
  const [first, last] = [points[0], points.at(-1)];
  const isOneDay = range.from === range.to;
  const table = useRef<DataTableHandle>(null);
  /** The switch is no Tab stop, so after a press with the mouse the keys go on from its row. */
  function goOnFrom(event: MouseEvent, id: string) {
    table.current?.showRow(id);
    event.currentTarget.closest<HTMLElement>('[role="grid"]')?.focus({ preventScroll: true });
  }

  const amount = (value: number | null, account: NetWorthAccount, missing: string) => (
    <span className={cn(!account.counted && 'text-muted-foreground')}>
      {value === null ? (
        <span className="text-xs text-muted-foreground">{missing}</span>
      ) : (
        <Money amount={value} currency={currency} />
      )}
    </span>
  );
  const atStart = (account: NetWorthAccount) =>
    amount(
      account.start,
      account,
      account.closedOn && account.closedOn <= range.from ? 'Closed' : 'No records',
    );
  const atEnd = (account: NetWorthAccount) =>
    amount(account.end, account, account.closedOn ? 'Closed' : 'No records');
  const changed = (account: NetWorthAccount) =>
    changeOf(account) === null ? (
      <span className="text-xs text-muted-foreground">–</span>
    ) : (
      <DeltaBadge
        {...change(account.end ?? 0, account.start ?? 0, {
          goodWhen: account.counted ? goodWhen[account.side] : undefined,
        })}
      />
    );

  const columns: DataColumn<NetWorthAccount>[] = [
    {
      id: 'name',
      header: 'Account',
      width: 230,
      value: ({ name }) => name,
      cell: (account) => (
        <>
          <NameLink account={account} />
          <span className="block truncate text-xs text-muted-foreground">{describe(account)}</span>
        </>
      ),
      footer: 'Net worth',
    },
    {
      id: 'start',
      header: formatDate(range.from),
      numeric: true,
      value: ({ start }) => start,
      cell: atStart,
      footer: first && <Money amount={netOf(first)} currency={currency} />,
    },
    {
      id: 'end',
      header: 'Today',
      numeric: true,
      value: ({ end }) => end,
      cell: atEnd,
      footer: last && <Money amount={netOf(last)} currency={currency} />,
    },
    {
      id: 'change',
      header: 'Change',
      numeric: true,
      width: 190,
      value: changeOf,
      cell: changed,
      footer: first && last && (
        <DeltaBadge {...change(netOf(last), netOf(first), { goodWhen: 'up' })} />
      ),
    },
    {
      id: 'counted',
      header: 'Counts',
      width: 84,
      align: 'end',
      cell: (account) => (
        <CountSwitch account={account} onPress={(event) => goOnFrom(event, account.id)} />
      ),
    },
  ];
  // With a single day there is nothing to compare.
  const shown = isOneDay ? columns.filter(({ id }) => id !== 'start' && id !== 'change') : columns;
  const count = accounts.filter(({ counted }) => counted).length;

  return (
    <DataTable
      ref={table}
      label={`Accounts in net worth, ${currency}`}
      rows={accounts}
      columns={shown}
      getRowId={({ id }) => id}
      getRowLabel={({ name }) => name}
      density="comfortable"
      // Every account shows at once, so the page scrolls and not the table.
      className="max-h-none overscroll-auto"
      keyHelp="C counts the account in net worth, or leaves it out."
      getSection={({ side }) => ({
        key: side,
        label: (
          <SideHeading label={side === 'asset' ? 'Assets' : 'Debts'}>
            {last && (
              <Money
                amount={side === 'asset' ? last.assets : last.debts}
                currency={currency}
                className="text-foreground"
              />
            )}
          </SideHeading>
        ),
      })}
      onRowActivate={({ id: accountId }) =>
        void navigate({ to: '/accounts/$accountId', params: { accountId } })
      }
      renderCard={(account) => (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <NameLink account={account} />
            <p className="truncate text-xs text-muted-foreground">{describe(account)}</p>
          </div>
          <div className="text-right">
            <div className="font-semibold">{atEnd(account)}</div>
            {!isOneDay && changed(account)}
          </div>
          <CountSwitch account={account} />
        </div>
      )}
      toolbar={
        <p className="text-muted-foreground">
          {count} of {accounts.length} {accounts.length === 1 ? 'account counts' : 'accounts count'}
        </p>
      }
    />
  );
}

const describe = (account: NetWorthAccount) =>
  account.closedOn ? `Closed on ${formatDate(account.closedOn)}` : describeAccount(account);

function SideHeading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex items-center gap-4 py-1">
      <span className="mr-auto">{label}</span>
      {children}
    </span>
  );
}

function NameLink({
  account: { id, name, counted, closedOn, hidden },
}: {
  account: NetWorthAccount;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Link
        to="/accounts/$accountId"
        params={{ accountId: id }}
        className={cn(
          'tap-text truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
          !counted && 'text-muted-foreground',
        )}
      >
        {name}
      </Link>
      {closedOn && <Badge variant="secondary">Closed</Badge>}
      {hidden && <Badge variant="outline">Hidden</Badge>}
    </span>
  );
}

/** In a table it is no Tab stop, like everything there, and answers to a key instead. */
const inTableProps = {
  title: 'Count in net worth (C)',
  'aria-keyshortcuts': 'C',
  tabIndex: -1,
};
function CountSwitch({
  account,
  onPress,
}: {
  account: NetWorthAccount;
  /** Only in a table. */
  onPress?: (event: MouseEvent) => void;
}) {
  const { counted, setCounted } = useCounted(account);
  return (
    <Switch
      checked={counted}
      onCheckedChange={setCounted}
      aria-label={`Count ${account.name} in net worth`}
      // Not `undefined` for each of them, which would take away the Tab stop it has by itself.
      {...(onPress && { ...inTableProps, onClick: onPress })}
    />
  );
}
