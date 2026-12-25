import { Link } from '@tanstack/react-router';
import { Wallet } from 'lucide-react';
import { useId } from 'react';
import { defaultSpan, type Projection, spans } from '@/shared/calendar';
import type { Currency } from '@/shared/money';
import { EmptyState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { LabelledSelect } from '@/web/features/spending/labelled-select';
import { useReference } from '@/web/lib/reference';
import { Answer, ChosenAccounts, HorizonNote, useAccounts } from './calendar-parts';
import {
  type CalendarSearch,
  noDay,
  type OnChange,
  spanLabels,
  spanParam,
} from './calendar-search';
import { DayPanel } from './day-panel';
import { useDayOpener } from './day-sheet';
import { ProjectionView } from './projection-view';
import { useProjection } from './queries';

const spanOptions = spans.map((value) => ({ value, label: spanLabels[value] }));

interface ProjectionTabProps {
  search: CalendarSearch;
  onChange: OnChange;
}

/** What the accounts will hold. */
export function ProjectionTab({ search, onChange }: ProjectionTabProps) {
  const answer = useProjection(search);
  const isCurrent = !answer.isMissing && !answer.isPlaceholderData;
  return (
    <div className="space-y-6">
      <Controls
        search={search}
        overdue={isCurrent ? (answer.data?.overdue ?? 0) : 0}
        onChange={onChange}
      />
      <Answer {...answer} label="Loading what is to come" onChange={onChange}>
        {(data, isStale) => (
          <Projections
            data={data}
            search={isStale ? { ...search, ...noDay } : search}
            onChange={onChange}
          />
        )}
      </Answer>
    </div>
  );
}

function Controls({ search, overdue, onChange }: ProjectionTabProps & { overdue: number }) {
  const switchId = useId();
  const { data: reference } = useReference();
  // What the server takes when none is chosen.
  const hasCash = reference?.accounts.some(
    ({ kind, closed, hidden }) => kind === 'cash' && !closed && !hidden,
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <ChosenAccounts
        search={search}
        placeholder={hasCash === false ? 'All accounts' : 'Cash accounts'}
        onChange={onChange}
      />
      <LabelledSelect
        label="How far ahead"
        options={spanOptions}
        value={search.span ?? defaultSpan}
        onChange={(next) => onChange({ span: spanParam(next), ...noDay })}
        className="w-44"
      />
      <div className="flex items-center gap-2">
        <Switch
          id={switchId}
          checked={search.overdue === 'out'}
          onCheckedChange={(checked) =>
            onChange({ overdue: checked ? 'out' : undefined, ...noDay })
          }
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
}: ProjectionTabProps & { data: Projection }) {
  const { accounts, nameOf } = useAccounts();
  const { whole, remember, finalFocus } = useDayOpener(currency);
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
    remember();
    onChange({ day: date, currency: own });
  };
  return (
    <div ref={whole} className="space-y-8">
      <HorizonNote horizon={horizon} until={range.to} />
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
        nameOf={nameOf}
        onClose={() => onChange(noDay)}
        finalFocus={finalFocus}
      />
    </div>
  );
}
