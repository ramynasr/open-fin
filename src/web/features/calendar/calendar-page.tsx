import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { SearchX, TriangleAlert, Wallet } from 'lucide-react';
import { useId, useMemo, useRef } from 'react';
import { accountIdsText, defaultSpan, type Projection, spans } from '@/shared/calendar';
import type { Currency } from '@/shared/money';
import { AccountPicker } from '@/web/components/account-picker';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { LabelledSelect } from '@/web/features/spending/labelled-select';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { type CalendarSearch, spanLabels, spanParam, useCalendarSearch } from './calendar-search';
import { DayPanel } from './day-panel';
import { findChartCaption, ProjectionView } from './projection-view';
import { useProjection } from './queries';

const spanOptions = spans.map((value) => ({ value, label: spanLabels[value] }));

const noDay = { day: undefined, currency: undefined };

export function CalendarPage() {
  const search = useSearch({ from: '/calendar' });
  const change = useCalendarSearch();
  const { data, error, refetch, isPlaceholderData, isMissing } = useProjection(search);
  // The day in the URL was chosen among the days from before.
  const choose: OnChange = (changes) => change({ ...noDay, ...changes });
  return (
    <PageShell
      title="Calendar"
      description="What is known to come, and what it leaves in your accounts."
    >
      <div className="space-y-6">
        <Controls
          search={search}
          overdue={isMissing || isPlaceholderData ? 0 : (data?.overdue ?? 0)}
          onChange={choose}
        />
        {/* Before the data: what was shown of an account must not stay when the account is gone. */}
        {isMissing ? (
          <EmptyState
            icon={SearchX}
            title="No such account"
            description="One of the accounts in this link may have been deleted."
            action={
              <Button onClick={() => choose({ account: undefined })}>Look at the others</Button>
            }
          />
        ) : data ? (
          <div
            // What is still shown belongs to the choice from before.
            inert={isPlaceholderData}
            aria-busy={isPlaceholderData}
            className={cn(isPlaceholderData && 'opacity-60')}
          >
            <Projections
              data={data}
              search={isPlaceholderData ? { ...search, ...noDay } : search}
              onChange={change}
            />
          </div>
        ) : error ? (
          <ErrorState description={error.message} onRetry={() => void refetch()} />
        ) : (
          <LoadingState label="Loading what is to come" />
        )}
      </div>
    </PageShell>
  );
}

type OnChange = (changes: Partial<CalendarSearch>) => void;

function Controls({
  search: { span = defaultSpan, account, overdue: isOut },
  overdue,
  onChange,
}: {
  search: CalendarSearch;
  overdue: number;
  onChange: OnChange;
}) {
  const switchId = useId();
  const { data: reference } = useReference();
  // What the server takes when none is chosen.
  const hasCash = reference?.accounts.some(
    ({ kind, closed, hidden }) => kind === 'cash' && !closed && !hidden,
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <div className="w-full sm:w-64">
        <AccountPicker
          multiple
          label="Accounts"
          placeholder={hasCash === false ? 'All accounts' : 'Cash accounts'}
          value={account ? accountIdsText.parse(account) : []}
          onChange={(ids) => onChange({ account: ids.join('.') || undefined })}
        />
      </div>
      <LabelledSelect
        label="How far ahead"
        options={spanOptions}
        value={span}
        onChange={(next) => onChange({ span: spanParam(next) })}
        className="w-44"
      />
      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={isOut === 'out'}
          onCheckedChange={(checked) => onChange({ overdue: checked ? 'out' : undefined })}
        />
        <label htmlFor={switchId}>
          Leave out overdue{overdue > 0 && ` (${overdue.toLocaleString('en-CA')})`}
        </label>
      </div>
    </div>
  );
}

function Projections({
  data: { currencies, range, horizon },
  search: { day, currency },
  onChange,
}: {
  data: Projection;
  search: CalendarSearch;
  onChange: OnChange;
}) {
  const { data: reference } = useReference();
  const accounts = useMemo(
    () => new Map(reference?.accounts.map((account) => [account.id, account])),
    [reference],
  );
  const whole = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  if (currencies.length === 0) {
    return (
      <EmptyState
        icon={Wallet}
        title="There is no account to look ahead in"
        description="Add an account and what repeats in it, and you see here what it will hold."
        action={
          <Link to="/accounts" className={buttonVariants()}>
            Go to accounts
          </Link>
        }
      />
    );
  }
  // An old link can name a day that has passed since, or a currency that none of the accounts has.
  const isShown = day !== undefined && day >= range.from && day <= range.to;
  const projection = currencies.find((each) => each.currency === currency);
  const openDay = (own: Currency) => (date: string) => {
    opener.current = document.activeElement;
    onChange({ day: date, currency: own });
  };
  /** Back to what opened the day, unless a link did, or it went with the last event of the day. */
  const finalFocus = () => {
    const from = opener.current;
    return from instanceof HTMLElement && from.isConnected ? from : findChartCaption(whole.current);
  };
  return (
    <div ref={whole} className="space-y-8">
      {horizon < range.to && (
        <p className="flex items-start gap-2.5 rounded-lg border px-3 py-2">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          What repeats is worked out up to {formatDate(horizon)} only, so it is missing after that
          day. The daily update adds the rest.
        </p>
      )}
      {currencies.map((each) => (
        <ProjectionView
          key={each.currency}
          projection={each}
          accounts={accounts}
          isNamed={currencies.length > 1}
          onOpenDay={openDay(each.currency)}
        />
      ))}
      <DayPanel
        open={isShown && projection ? { date: day, projection } : null}
        nameOf={(id) => accounts.get(id)?.name ?? 'Another account'}
        onClose={() => onChange(noDay)}
        finalFocus={finalFocus}
      />
    </div>
  );
}
