import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowLeft, FileInput, SearchX, Trash2 } from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';
import { type Account, type AccountDetail, availableCredit } from '@/shared/accounts';
import { type DateRangeSpec, dateRangePresets, resolveRange } from '@/shared/dates';
import { readDates, writeDates } from '@/shared/filters';
import { formatMoney } from '@/shared/money';
import { LineSeries } from '@/web/components/charts/charts';
import { DateRangePicker } from '@/web/components/date-range-picker';
import { FailedRefresh, FirstLoad, Kept } from '@/web/components/figures';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { useAccountDialogs } from './account-dialogs';
import { AccountMenu } from './account-menu';
import { AccountRegister } from './account-register';
import { ImportNote } from './import-notes';
import { describeAccount } from './labels';
import { accountQuery, useRemoveCorrection } from './queries';
import { findPage, focusPage, useKeptFocus } from './use-kept-focus';

const defaultPeriod = dateRangePresets['recent-3-months'];

/** Give it the account as its `key`. */
export function AccountPage({ accountId }: { accountId: string }) {
  const { range: asked } = useSearch({ from: '/accounts/$accountId' });
  const today = useToday();
  const wanted = asked ? readDates(asked) : null;
  // Since a day that is still to come is no period, and the server would refuse it.
  const isAhead = wanted?.kind === 'since' && wanted.from > today;
  const spec = wanted && !isAhead ? wanted : defaultPeriod;
  const { from, to } = resolveRange(spec, today);
  const range = { to, ...(from && { from }) };
  const found = useQuery(accountQuery(accountId, range));
  const { data, error } = found;
  // Stays on the page while another period loads, or when it cannot.
  const lastRange = useRef(range);
  if (data) lastRange.current = range;
  const last = useQuery({ ...accountQuery(accountId, lastRange.current), enabled: false });
  const detail = data ?? last.data;
  const navigate = useNavigate();
  const setPeriod = (next: DateRangeSpec) => {
    const text = writeDates(next);
    void navigate({
      to: '/accounts/$accountId',
      params: { accountId },
      // The default does not name itself.
      search: { range: text === writeDates(defaultPeriod) ? undefined : text },
      resetScroll: false,
    });
  };

  const { ask, dialogs } = useAccountDialogs({ onDeleted: leave, restingPlace: findPage });
  async function leave() {
    await navigate({ to: '/accounts' });
    // The dialog that had the focus is gone with this page.
    focusPage();
  }

  const status = error instanceof ApiError ? error.status : null;
  // An id that is not one gets a 400, which to the owner is the same.
  const isMissing = status === 404 || (status === 400 && !detail);

  if (!detail || isMissing) {
    return (
      <PageShell title="Account">
        {isMissing ? (
          <EmptyState
            icon={SearchX}
            title="No such account"
            description="It may have been deleted."
            action={
              <Link to="/accounts" className={buttonVariants()}>
                See your accounts
              </Link>
            }
          />
        ) : (
          <FirstLoad of={[found]} title="The account could not load" label="Loading the account" />
        )}
      </PageShell>
    );
  }

  const { account, series, corrections } = detail;
  return (
    <PageShell
      title={account.name}
      description={describeAccount(account)}
      actions={
        <>
          <Link to="/accounts" className={buttonVariants({ variant: 'ghost' })}>
            <ArrowLeft />
            All accounts
          </Link>
          <Link
            to="/settings/import"
            search={{ account: account.id }}
            aria-label={`Import a file into ${account.name}`}
            className={buttonVariants({ variant: 'outline' })}
          >
            <FileInput />
            Import
          </Link>
          <AccountMenu account={account} onAsk={ask} />
        </>
      }
    >
      {/* The balance is of the last period that loaded, when this one did not. */}
      <FailedRefresh of={[found, last]} />
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem] lg:items-start">
        <div className="min-w-0">
          <section aria-label="Balance" className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-sm font-normal text-muted-foreground">Balance today</h2>
                <Money
                  amount={account.balance}
                  currency={account.currency}
                  className="text-3xl font-semibold font-stretch-[108%]"
                />
              </div>
              <div className="w-48">
                <DateRangePicker
                  label="Period"
                  value={spec}
                  onChange={(next) => next && setPeriod(next)}
                  allowAny={false}
                />
              </div>
            </div>
            {error && !data ? (
              <ErrorState
                title="This period could not load"
                error={error}
                onRetry={() => void found.refetch()}
              />
            ) : (
              // The rest of the page does not go by the period.
              <Kept isStale={!data}>
                <BalanceChart account={account} series={series} />
              </Kept>
            )}
          </section>
        </div>
        <div className="min-w-0 space-y-4">
          <KeyFacts account={account} />
          <Corrections account={account} corrections={corrections} />
        </div>
        <AccountRegister account={account} />
      </div>
      {dialogs}
    </PageShell>
  );
}

function BalanceChart({ account, series }: Pick<AccountDetail, 'account' | 'series'>) {
  const isHidden = useAmountsHidden();
  const periods = useMemo(
    () => series.map(({ date }) => ({ key: date, label: formatDate(date) })),
    [series],
  );
  const lines = [
    { key: 'balance', label: 'Balance', color: 'blue', values: series.map((day) => day.balance) },
  ] as const;
  const format = (cents: boolean) => (value: number) =>
    isHidden ? hiddenAmount : formatMoney(value, account.currency, { cents });
  return (
    <LineSeries
      label="Balance over time"
      periods={periods}
      lines={lines}
      formatValue={format(true)}
      formatTick={format(false)}
      emptyText="This account has no records in this period."
      className="h-64"
    />
  );
}

const exclusions = [
  ['excludeFromPlan', 'the plan'],
  ['excludeFromReports', 'reports'],
  ['excludeFromNetWorth', 'net worth'],
] as const;
const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

function KeyFacts({ account }: { account: Account }) {
  const { currency, creditLimit, interestRateBps, openingBalance, openingDate, imported } = account;
  const left = availableCredit(account);
  const leftOut = exclusions.filter(([key]) => account[key]).map(([, label]) => label);
  return (
    <section aria-label="Details" className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <h2 className="text-base">Details</h2>
        {account.closed && <Badge variant="secondary">Closed</Badge>}
        {account.hidden && <Badge variant="outline">Hidden</Badge>}
      </div>
      <dl className="space-y-1.5">
        <Fact label="Currency">{currency}</Fact>
        {left !== null && (
          <Fact label="Credit left">
            <Money amount={left} currency={currency} />
          </Fact>
        )}
        {creditLimit !== null && (
          <Fact label="Credit limit">
            <Money amount={creditLimit} currency={currency} />
          </Fact>
        )}
        {account.setAside > 0 && (
          <>
            <Fact label="Set aside for goals">
              <Money amount={account.setAside} currency={currency} />
            </Fact>
            <Fact label="Available">
              <Money amount={account.available} currency={currency} />
            </Fact>
          </>
        )}
        {interestRateBps !== null && <Fact label="Interest">{interestRateBps / 100}% a year</Fact>}
        {openingBalance !== null && openingDate && (
          <Fact label={`Opened with, ${formatDate(openingDate)}`}>
            <Money amount={openingBalance} currency={currency} />
          </Fact>
        )}
        {leftOut.length > 0 && <Fact label="Left out of">{listOf.format(leftOut)}</Fact>}
        {imported && <Fact label="Imported through">{formatDate(imported.through)}</Fact>}
      </dl>
      <ImportNote account={account} />
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function Corrections({ account, corrections }: Pick<AccountDetail, 'account' | 'corrections'>) {
  const remove = useRemoveCorrection(account.id);
  const heading = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useKeptFocus(corrections, () => heading.current);
  const hasOwn = corrections.some(({ source }) => source === 'manual');
  return (
    <section
      aria-label="Balance corrections"
      className="space-y-3 rounded-xl border bg-card p-4 sm:p-5"
      {...keepsFocus}
    >
      <h2 ref={heading} tabIndex={-1} className="text-base outline-none">
        Balance corrections
      </h2>
      {corrections.length === 0 ? (
        <p className="text-muted-foreground">
          None. When your bank shows another balance, correct it from the menu above.
        </p>
      ) : (
        <ul
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a long list scrolls, and may have no button
          tabIndex={0}
          aria-label="Balance corrections"
          className="max-h-72 space-y-1 overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {corrections.map((correction) => {
            const { id, date, balance, source } = correction;
            return (
              <li key={id} className="flex items-center gap-2">
                <div className="mr-auto text-muted-foreground">
                  {formatDate(date)}
                  {source === 'import' && <p className="text-xs">From an import</p>}
                </div>
                <Money amount={balance} currency={account.currency} />
                {source === 'manual' ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="max-md:size-11"
                    disabled={remove.isPending}
                    // Keeps the focus until the row goes, and `useKeptFocus` takes over.
                    focusableWhenDisabled
                    aria-label={`Remove the correction of ${formatDate(date)}`}
                    onClick={() => remove.mutate(correction)}
                  >
                    <Trash2 />
                  </Button>
                ) : (
                  // Keeps the amounts under each other.
                  hasOwn && <span className="size-8 shrink-0 max-md:size-11" />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
