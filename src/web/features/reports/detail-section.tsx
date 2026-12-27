import { useInfiniteQuery } from '@tanstack/react-query';
import { List } from 'lucide-react';
import { createContext, type ReactNode, useContext, useRef } from 'react';
import { type DateRange, periodOf, periodRange } from '@/shared/dates';
import type { Detail, DetailSection as Section } from '@/shared/detail';
import { filterToParams } from '@/shared/filters';
import type { LedgerLine } from '@/shared/ledger';
import { type Currency, formatMoney } from '@/shared/money';
import type { Reference } from '@/shared/reference';
import type { Drill, Report, ReportGroup } from '@/shared/reports';
import { BarSeries } from '@/web/components/charts/charts';
import { hiddenAmount, Money, useAmountsHidden } from '@/web/components/money';
import { StatCard } from '@/web/components/stat-card';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import {
  type DetailItem,
  type DetailTarget,
  narrowTo,
  useOpenDetail,
  wholeReport,
} from './detail-search';
import { categoryText, LinesTable, payeeOf, RegisterLink } from './lines-panel';
import { reportLinesOptions } from './queries';
import { currencyNames, datesOf, periodLabel, spanLabel, typeLabels } from './report-search';
import { GroupTable, shareText } from './report-table';

const verbs = { spending: 'Spent', income: 'Received' } as const;

interface SectionProps {
  item: DetailItem;
  reference: Reference;
  detail: Detail;
  section: Section;
  /** The page as it is, to open others like it. */
  target: DetailTarget;
  /** Opens the lines of a month in the chart. */
  onOpenMonth: (month: string) => void;
}

/** " from Jun 2025 to May 2026", or nothing without months. */
export function monthsOf({ months }: Detail): string {
  const [first, last] = [months[0], months.at(-1)];
  return first && last ? ` from ${spanLabel(`${first}..${last}`)}` : '';
}

/** One currency of a detail. */
export function DetailSection(props: SectionProps) {
  const { item, reference, detail, section, target, onOpenMonth } = props;
  const { config, range, insideBy } = detail;
  const { currency, total, share, average, parts, inside, largest } = section;
  const { filter, by } = target;
  const type = config.type === 'income' ? 'income' : 'spending';
  const isOnly = detail.currencies.length === 1;
  const isFiltered = Object.keys(filterToParams({ ...filter, dates: undefined })).length > 0;
  const list = useRef<HTMLDivElement>(null);
  const openDetail = useOpenDetail();
  const narrowed = narrowTo(filter, config, detail.key, reference);

  /** What is under it and inside it are each a report of their own, about nothing else. */
  const table = (
    groupedBy: typeof by,
    groups: ReportGroup[],
    openAs: (key: string) => DetailTarget,
  ) => {
    const leads = { income: null, spending: null, amount: null };
    const report: Report = { ...config, by: groupedBy, range, periods: [], currencies: [], leads };
    return (
      <GroupTable
        report={report}
        section={{ currency, total, periods: [], groups }}
        onDrill={({ group }) => group?.keys[0] && openDetail(openAs(group.keys[0]))}
      />
    );
  };

  return (
    <Level.Provider value={isOnly ? 'h2' : 'h3'}>
      <section aria-label={currencyNames[currency]} className="space-y-6">
        {!isOnly && <h2 className="text-lg">{currencyNames[currency]}</h2>}
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard
              label={
                range.from
                  ? `${verbs[type]}, ${datesOf(detail)}`
                  : `${verbs[type]} up to ${formatDate(range.to ?? detail.today)}`
              }
              value={<Money amount={total.amount} currency={currency} />}
            />
            <StatCard
              label={isFiltered ? `Share of the filtered ${type}` : `Share of all ${type}`}
              value={shareText(share)}
              link={wholeReport(target)}
            />
            <StatCard
              label="Average per month"
              value={average ? <Money amount={average.amount} currency={currency} /> : '–'}
            />
          </div>
          <Notes detail={detail} refunds={total.refunds} currency={currency} />
          {total.count > 0 && (
            <Button
              variant="outline"
              onClick={() => list.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()}
            >
              <List aria-hidden />
              {total.count === 1 ? 'See the line' : `See the ${total.count.toLocaleString()} lines`}
            </Button>
          )}
        </div>
        <div className="rounded-xl border bg-card p-4">
          <MonthChart {...{ item, detail, section }} onSelect={onOpenMonth} />
        </div>
        {total.count === 0 ? (
          <p className="text-muted-foreground">There is no {type} here in these dates.</p>
        ) : (
          <>
            {parts.length > 0 && (
              <Block title="Sub-categories">
                {table('category', parts, (key) => ({ ...target, key }))}
              </Block>
            )}
            <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_19rem]">
              <Block title={insideBy === 'payee' ? 'Payees' : 'Categories'}>
                {table(insideBy, inside, (key) => ({
                  ...{ ...target, by: insideBy, key },
                  filter: narrowed ?? filter,
                }))}
                {!narrowed && (
                  <p className="text-xs text-muted-foreground">
                    Each {insideBy} opens with all of its {type} in these dates, not only the part
                    of it here.
                  </p>
                )}
              </Block>
              {largest.length > 0 && (
                <Block title="Largest lines">
                  <LargestLines {...{ lines: largest, currency, reference }} />
                </Block>
              )}
            </div>
            <Block title="All lines">
              <div ref={list}>
                <Lines {...{ item, detail, currency, filter }} />
              </div>
            </Block>
          </>
        )}
      </section>
    </Level.Provider>
  );
}

/** With several currencies, each has a heading above those of its blocks. */
export const Level = createContext<'h2' | 'h3'>('h2');

/** A part of a section, under a heading of its own. */
export function Block({ title, children }: { title: string; children: ReactNode }) {
  const Heading = useContext(Level);
  return (
    <div className="min-w-0 space-y-3">
      <Heading className="text-base">{title}</Heading>
      {children}
    </div>
  );
}

/** What the figures above the chart do and do not cover. */
function Notes({
  detail: { span, since, today, months, range },
  refunds,
  currency,
}: {
  detail: Detail;
  refunds: number;
  currency: Currency;
}) {
  const [first, last] = [months[0], months.at(-1)];
  const isCutShort = since !== null && first !== undefined && since > periodRange(first).from;
  const isWhole = first && last && isSame(range, { from: first, to: last }, today);
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {refunds > 0 && (
        <p>
          After <Money amount={refunds} currency={currency} /> of refunds.
        </p>
      )}
      <p>
        {span
          ? `The average is over ${span.count === 1 ? 'one full month' : `${span.count} full months`}, ${spanLabel(span.key)}.`
          : 'There is no average yet, because the chart has no full month of records.'}
        {last === periodOf(today, 'month') && ` ${periodLabel(last)} is still in progress.`}
        {isCutShort && ` Records begin on ${formatDate(since)}.`}
      </p>
      {!isWhole && <p>The bars are whole months. The other figures are for the dates above.</p>}
    </div>
  );
}

/** Whether some dates are those of whole months, the last of which may stop today. */
const isSame = ({ from, to }: Detail['range'], months: DateRange, today: string) =>
  (from === null || from === periodRange(months.from).from) &&
  (to === periodRange(months.to).to || to === today);

function MonthChart({
  item,
  detail: { config, months, currencies, span, since },
  section: { currency, months: figures, average },
  onSelect,
}: Pick<SectionProps, 'item' | 'detail' | 'section'> & { onSelect: (month: string) => void }) {
  const isHidden = useAmountsHidden();
  const label = `${config.type === 'income' ? typeLabels.income : typeLabels.spending} by month`;
  const amountOf = (month: string, index: number) =>
    // A month with records and nothing here is a zero. One before them is not known.
    figures[index]?.amount ?? (since && since <= periodRange(month).to ? 0 : null);
  return (
    <BarSeries
      label={currencies.length > 1 ? `${label}, ${currency}` : label}
      heading="Month"
      data={months.map((month, index) => ({
        key: month,
        label: periodLabel(month),
        value: amountOf(month, index),
      }))}
      color={item.color}
      target={span && average ? { label: 'Average', value: average.amount } : undefined}
      formatValue={(amount) => (isHidden ? hiddenAmount : formatMoney(amount, currency))}
      formatTick={(amount) =>
        isHidden ? hiddenAmount : formatMoney(amount, currency, { cents: false })
      }
      onSelect={({ key }) => onSelect(key)}
      canSelect={({ key }) => figures[months.indexOf(key)] != null}
      className="h-64"
    />
  );
}

interface LargestLinesProps {
  lines: LedgerLine[];
  currency: Currency;
  reference: Reference;
}

export function LargestLines({ lines, currency, reference }: LargestLinesProps) {
  const names = new Map(reference.categories.map(({ id, name }) => [id, name]));
  return (
    <ol
      aria-label={`Largest lines, ${currency}`}
      className="divide-y overflow-hidden rounded-xl border bg-card"
    >
      {lines.map((line) => (
        <li key={line.id} className="flex justify-between gap-3 px-3 py-2">
          <div className="min-w-0">
            <div className="truncate">{payeeOf(line)}</div>
            <div className="truncate text-xs text-muted-foreground">
              {[formatDate(line.date), categoryText(names, line.categoryId)]
                .filter(Boolean)
                .join(', ')}
            </div>
          </div>
          <Money amount={line.amount} currency={currency} tone="direction" />
        </li>
      ))}
    </ol>
  );
}

function Lines({
  item,
  detail: { key, config },
  currency,
  filter,
}: Pick<SectionProps, 'item' | 'detail'> & Pick<DetailTarget, 'filter'> & { currency: Currency }) {
  const drill: Drill = { currency, group: { keys: [key] } };
  const lines = useInfiniteQuery(reportLinesOptions(useToday(), config, filter, drill));
  const page = lines.data?.pages[0];
  return (
    <div className="space-y-3">
      <LinesTable label={`Lines of ${item.name}, ${currency}`} currency={currency} lines={lines} />
      {page && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden">
          <RegisterLink {...{ config, filter, drill, first: page }} />
        </div>
      )}
    </div>
  );
}
