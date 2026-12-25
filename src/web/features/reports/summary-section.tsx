import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { PeriodComparison } from '@/shared/comparison';
import { today } from '@/shared/dates';
import type { DetailType } from '@/shared/detail';
import type { Currency } from '@/shared/money';
import type { Reference } from '@/shared/reference';
import type { Drill, Figure, ReportGroup } from '@/shared/reports';
import {
  type BiggestChanges,
  type ChangedGroup,
  reportIn,
  type SummarySection as Section,
  type Summary,
  savingsRate,
  topShown,
} from '@/shared/summary';
import { DeltaBadge, type DeltaBadgeProps } from '@/web/components/delta-badge';
import { Money } from '@/web/components/money';
import { StatCard } from '@/web/components/stat-card';
import { canFlow, IncomeSummary, SpendingFlow } from '@/web/features/spending/spending-flow';
import {
  comparedDates,
  groupTarget,
  missingText,
  periodParams,
  spendingSearch,
  withDates,
} from '@/web/features/spending/spending-search';
import { ComparisonTable } from './comparison';
import { useOpenDetail, wholeGroup } from './detail-search';
import { Block, LargestLines, Level } from './detail-section';
import { ReportChart } from './report-chart';
import { currencyNames } from './report-search';
import { DrillCell, GroupTable, NetTable, shareText } from './report-table';
import { useChange } from './use-change';

interface SectionProps {
  summary: Summary;
  section: Section;
  /** The names of the categories. */
  reference: Reference;
  /** Opens the lines behind a figure, or behind the same one of the period before. */
  onDrill: (drill: Drill, isOther?: boolean) => void;
}

/** One currency of a month or a year. */
export function SummarySection({ summary, section, reference, onDrill }: SectionProps) {
  const { period, average } = summary;
  const { currency, net, spending, payees, changes, largest } = section;
  const { comparison } = summary.net;
  const isYear = period.length === 4;
  const unit = isYear ? 'year' : 'month';
  const isOnly = summary.currencies.length === 1;
  const suffix = isOnly ? '' : `, ${currency}`;
  const isPartly = Boolean(comparison?.partlySince);
  const change = useChange(currency, isPartly);
  const openDetail = useOpenDetail();

  /** The page of a category or payee over the period, or over what it is compared with. */
  const openGroup = (
    by: 'category' | 'payee',
    key: string,
    { type, isOther }: { type?: DetailType; isOther?: boolean } = {},
  ) => {
    const target = groupTarget({ query: { by, period }, unit, filter: {} }, key, today(), { type });
    const other = isOther ? comparison?.other : null;
    openDetail(other ? { ...target, filter: withDates({}, other) } : target);
  };
  /** Opens its lines, when there are any. */
  const totalOf = (part: 'income' | 'spending' | 'amount') => {
    const amount = <Money amount={net.total[part]} currency={currency} />;
    const hasLines = part === 'amount' ? net.total.count > 0 : net.total[part] !== 0;
    if (!hasLines) return amount;
    const drill = { currency, ...(part !== 'amount' && { part }) };
    return <DrillCell onClick={() => onDrill(drill)}>{amount}</DrillCell>;
  };
  const spendingReport = reportIn(summary, 'spending');
  const Categories = comparison?.other ? ComparisonTable : GroupTable;
  const top = (groups: readonly ReportGroup[]) =>
    groups
      .filter(({ amount }) => amount > 0)
      .slice(0, topShown)
      .map(({ key, name, amount, share, other }) => ({
        ...{ key, name, amount },
        note: share === null ? null : `${shareText(share)} of spending`,
        delta: other && change(amount, other.amount),
      }));
  const allBy = (by?: 'payee') => (
    <Link
      to="/spending"
      search={spendingSearch({ ...periodParams(period, today()), by })}
      className={textLink}
    >
      {by ? 'All payees' : 'All categories'}
    </Link>
  );

  return (
    <Level.Provider value={isOnly ? 'h2' : 'h3'}>
      <section aria-label={currencyNames[currency]} className="space-y-8">
        {!isOnly && <h2 className="text-lg">{currencyNames[currency]}</h2>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(['income', 'spending', 'amount'] as const).map((part) => (
            <StatCard
              key={part}
              label={cardLabels[part]}
              value={totalOf(part)}
              delta={
                net.other &&
                change(net.total[part], net.other[part], part === 'spending' ? 'down' : 'up')
              }
            />
          ))}
          <SavingsCard now={net.total} before={isPartly ? undefined : net.other} />
        </div>
        {isYear && (
          <Block title="Month by month">
            <div className="rounded-xl border bg-card p-4">
              <ReportChart
                report={reportIn(summary, 'net')}
                section={net}
                chart="time"
                onDrill={onDrill}
              />
            </div>
            <NetTable report={reportIn(summary, 'net')} section={net} onDrill={onDrill} />
          </Block>
        )}
        <Block title="Where the money went">
          <CashFlow
            section={section}
            label={`From income to spending${suffix}`}
            onOpen={(key, type) => openGroup('category', key, { type })}
            onDrill={onDrill}
          />
        </Block>
        {isYear && (
          <Block title="By category">
            <Categories
              report={spendingReport}
              section={spending}
              onDrill={(drill, isOther) => {
                const key = wholeGroup(drill);
                if (key) openGroup('category', key, { isOther });
                else onDrill({ ...drill, part: 'spending' }, isOther);
              }}
            />
          </Block>
        )}
        <div className="grid gap-x-6 gap-y-8 lg:grid-cols-2">
          {!isYear && (
            <Block title="Top categories">
              <GroupList
                label={`Top categories, ${currency}`}
                currency={currency}
                items={top(spending.groups)}
                emptyText="Nothing was spent."
                onOpen={(key) => openGroup('category', key)}
              />
              {allBy()}
            </Block>
          )}
          <Block title="Top payees">
            <GroupList
              label={`Top payees, ${currency}`}
              currency={currency}
              items={top(payees)}
              emptyText="Nothing was spent."
              onOpen={(key) => openGroup('payee', key)}
            />
            {allBy('payee')}
          </Block>
          {isYear && largest.length > 0 && (
            <Block title="Largest lines">
              <LargestLines lines={largest} currency={currency} reference={reference} />
            </Block>
          )}
        </div>
        <Block title="Biggest changes">
          <div className="grid gap-x-6 gap-y-6 lg:grid-cols-2">
            <Changes
              against={`the ${unit} before`}
              was="was"
              changes={changes.prior}
              currency={currency}
              isPartly={isPartly}
              missing="There are no records from the days before."
              onOpen={(key) => openGroup('category', key)}
            />
            {average && (
              <Changes
                against="the average"
                was="on average"
                dates={datesOfAverage(summary, average)}
                changes={changes.average}
                currency={currency}
                isPartly={average.partlySince !== null}
                missing={`${missingText(average, 'average-12', 'month')}.`}
                onOpen={(key) => openGroup('category', key)}
              />
            )}
          </div>
        </Block>
        {!isYear && largest.length > 0 && (
          <Block title="Largest lines">
            <LargestLines lines={largest} currency={currency} reference={reference} />
          </Block>
        )}
      </section>
    </Level.Provider>
  );
}

const cardLabels = { income: 'Income', spending: 'Spending', amount: 'Net income' } as const;
const textLink =
  'rounded-sm text-muted-foreground underline decoration-input underline-offset-3 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring';

const datesOfAverage = ({ net }: Summary, comparison: PeriodComparison) =>
  comparedDates('average-12', 'month', {
    range: net.range as { from: string; to: string },
    isInProgress: Boolean(net.comparison?.cutFrom),
    comparison,
  });

/** What part of the income was not spent, and how many percentage points that differs. */
function SavingsCard({ now, before }: { now: Figure; before: Figure | undefined }) {
  const rate = savingsRate(now);
  const other = before ? savingsRate(before) : null;
  return (
    <StatCard
      label="Savings rate"
      value={shareText(rate)}
      delta={
        rate === null || other === null
          ? undefined
          : {
              change: rate - other,
              formatValue: (points) => `${(points / 100).toFixed(1)} points`,
              goodWhen: 'up',
            }
      }
    />
  );
}

/** From the sources of income to the categories, or why that cannot be drawn. */
function CashFlow({
  section: { currency, spending, income },
  label,
  onOpen,
  onDrill,
}: {
  section: Section;
  label: string;
  onOpen: (key: string, type: DetailType) => void;
  onDrill: SectionProps['onDrill'];
}) {
  // Without the categories that only the period before has.
  const now = { ...spending, groups: spending.groups.filter(({ count }) => count > 0) };
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <IncomeSummary section={now} income={income} />
      {canFlow(now.groups, income.groups) ? (
        <SpendingFlow
          label={label}
          section={now}
          income={income}
          onSelect={(keys, { isIncome, isRest }) => {
            const part = isIncome ? 'income' : 'spending';
            const [key = ''] = keys;
            if (isRest) onDrill({ currency, part, group: { keys, except: true } });
            else onOpen(key, part);
          }}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          Not drawn: a group below zero has no share of the whole.
        </p>
      )}
    </div>
  );
}

interface ListItem {
  key: string;
  name: string;
  amount?: number;
  note: ReactNode;
  delta?: DeltaBadgeProps;
}

/** A few categories or payees, each of which opens its page. */
function GroupList({
  label,
  currency,
  items,
  emptyText,
  onOpen,
}: {
  label: string;
  currency: Currency;
  items: ListItem[];
  emptyText: string;
  onOpen: (key: string) => void;
}) {
  if (items.length === 0) return <p className="text-muted-foreground">{emptyText}</p>;
  return (
    <ol aria-label={label} className="divide-y overflow-hidden rounded-xl border bg-card">
      {items.map(({ key, name, amount, note, delta }) => (
        <li key={key}>
          <button
            type="button"
            onClick={() => onOpen(key)}
            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="min-w-0">
              <span className="block truncate">{name}</span>
              {note && <span className="block text-xs text-muted-foreground">{note}</span>}
            </span>
            <span className="shrink-0 text-right">
              {amount !== undefined && (
                <span className="block">
                  <Money amount={amount} currency={currency} />
                </span>
              )}
              {delta && <DeltaBadge {...delta} />}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

interface ChangesProps {
  /** For the middle of a sentence: "the month before". */
  against: string;
  /** Goes before the other amount. */
  was: string;
  dates?: string;
  changes: BiggestChanges | null;
  currency: Currency;
  isPartly: boolean;
  /** Why there are none. */
  missing: string;
  onOpen: (key: string) => void;
}

/** The categories that differ most from one other period or an average, both ways. */
function Changes({
  against,
  was,
  dates,
  changes,
  currency,
  isPartly,
  missing,
  onOpen,
}: ChangesProps) {
  const change = useChange(currency, isPartly);
  const itemOf = ({ key, name, amount, compared }: ChangedGroup): ListItem => ({
    ...{ key, name },
    note: (
      <>
        <Money amount={amount} currency={currency} />, {was}{' '}
        <Money amount={compared} currency={currency} />
      </>
    ),
    delta: change(amount, compared),
  });
  const sides = [
    { name: 'Spent more', groups: changes?.more ?? [] },
    { name: 'Spent less', groups: changes?.less ?? [] },
  ].filter(({ groups }) => groups.length > 0);
  return (
    <div className="min-w-0 space-y-3">
      <div>
        <p className="font-medium">Against {against}</p>
        {changes && dates && <p className="text-xs text-muted-foreground">{dates}</p>}
      </div>
      {!changes && <p className="text-muted-foreground">{missing}</p>}
      {changes && sides.length === 0 && (
        <p className="text-muted-foreground">No category is different.</p>
      )}
      {sides.map(({ name, groups }) => (
        <div key={name} className="space-y-1.5">
          <p aria-hidden className="text-xs text-muted-foreground">
            {name}
          </p>
          <GroupList
            label={`${name} than ${against}, ${currency}`}
            currency={currency}
            items={groups.map(itemOf)}
            emptyText=""
            onOpen={onOpen}
          />
        </div>
      ))}
    </div>
  );
}
