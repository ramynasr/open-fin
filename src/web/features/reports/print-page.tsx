import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowLeft, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatMoney } from '@/shared/money';
import {
  averageOfRow,
  changeOfRow,
  fullPeriods,
  type ReportRow,
  reportRows,
} from '@/shared/report-table';
import type { CurrencyReport, Report, ReportGroup } from '@/shared/reports';
import type { ReportView } from '@/shared/saved-reports';
import { FailedRefresh, FirstLoad, RefreshNotices } from '@/web/components/figures';
import { Money, useAmountsHidden } from '@/web/components/money';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { describeRange, formatDate } from '@/web/lib/date-text';
import { referenceQueryOptions } from '@/web/lib/reference';
import { ComparisonChart, ComparisonNote } from './comparison';
import { LeftOutMark, LeftOutNotice, leftOutIn, leftOutInBoth } from './left-out';
import { useReport } from './queries';
import { ReportChart } from './report-chart';
import { MatrixNotes } from './report-matrix';
import {
  compareLabel,
  currencyNames,
  datesOf,
  dayOf,
  describeFilter,
  describeReport,
  groupingLabels,
  periodLabel,
  readRequest,
  readSearch,
  typeLabels,
} from './report-search';
import { changeText, shareText } from './report-table';
import { useOpenReport } from './saved-actions';

/** A report as one sheet for paper or a PDF: light, whole, and without anything to press. */
export function PrintPage() {
  const isHidden = useAmountsHidden();
  const search = useSearch({ from: '/reports/print' });
  const { config, filter, view, compare } = readRequest(search);
  const report = useReport(config, filter, compare);
  const today = dayOf(report.data);
  const { chart, saved: settings } = readSearch(search, today);
  const { saved } = useOpenReport(search.saved);
  const reference = useQuery(referenceQueryOptions);
  const title = saved?.name ?? describeReport(settings);
  return (
    <div className="px-4 py-5 md:px-8 print:p-0">
      <title>{`${title} – Open Fin`}</title>
      <div className="mx-auto mb-4 flex max-w-[60rem] flex-wrap items-center gap-2 print:hidden">
        <Link to="/reports" search={search} className={cn(buttonVariants({ variant: 'outline' }))}>
          <ArrowLeft aria-hidden /> Back to the report
        </Link>
        <Button disabled={!report.data || reference.isPending} onClick={() => window.print()}>
          <Printer aria-hidden /> Print or save as PDF
        </Button>
      </div>
      <RefreshNotices>
        <FailedRefresh of={[report]} />
        {/* As wide as the paper, so that what is on screen is what comes out. */}
        <section
          // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls sideways on a narrow screen
          tabIndex={0}
          aria-label="Sheet to print"
          className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-ring print:overflow-visible"
        >
          <article className="paper mx-auto w-[60rem] space-y-6 border p-4 print:border-0 print:p-0">
            <header className="space-y-1">
              <h1 className="text-2xl leading-tight">{title}</h1>
              {saved && <p>{describeReport(settings)}</p>}
              <p>
                {describeRange(filter.dates)}
                {report.data && <>: {datesOf(report.data)}</>}
              </p>
              <p className="text-muted-foreground">
                {`${describeFilter(filter, reference.data, isHidden)}. Printed ${formatDate(today)}.`}
              </p>
            </header>
            {report.data ? (
              <>
                {report.data.excluded === 'show' && <LeftOutNotice report={report.data} />}
                <ComparisonNote report={report.data} />
                {report.data.currencies.length === 0 && (
                  <p>No lines match these dates and filters.</p>
                )}
                {report.data.currencies.map((section) => (
                  <section
                    key={section.currency}
                    aria-label={currencyNames[section.currency]}
                    className="space-y-5"
                  >
                    <h2 className="text-lg">{currencyNames[section.currency]}</h2>
                    <div inert className="break-inside-avoid">
                      {report.data.comparison?.other ? (
                        <ComparisonChart
                          report={report.data}
                          section={section}
                          onDrill={() => {}}
                        />
                      ) : (
                        <ReportChart
                          report={report.data}
                          section={section}
                          chart={chart}
                          onDrill={() => {}}
                        />
                      )}
                    </div>
                    <PaperTables report={report.data} section={section} view={view} />
                  </section>
                ))}
              </>
            ) : (
              <FirstLoad
                of={[report]}
                title="The report could not load"
                label="Loading the report"
              />
            )}
          </article>
        </section>
      </RefreshNotices>
    </div>
  );
}

interface PaperProps {
  report: Report;
  section: CurrencyReport;
  view: ReportView;
}

/** Everything the screen has, with every sub-category open. */
function PaperTables({ report, section, view }: PaperProps) {
  const { currency } = section;
  const { type, by, bucket, refunds } = report;
  const span = fullPeriods(report, dayOf(report), report.since ?? null);
  const money = (amount: number) => <Money amount={amount} currency={currency} />;
  const rows = reportRows(report, section);
  const { comparison } = report;
  const isNet = type === 'net';
  // Beside totals refunds are a column, and in a table by period a row, as on screen.
  const isApart =
    type === 'spending' &&
    refunds === 'separate' &&
    (view !== 'matrix' || Boolean(comparison?.other));
  const withoutRefunds = isApart ? rows.filter(({ kind }) => kind !== 'Refunds') : rows;
  const shareOfRow = ({ total }: ReportRow) =>
    shareText('share' in total ? (total as ReportGroup).share : null);
  const label = `${describeReport({ ...report, view, compare: comparison?.other ? comparison.compare : undefined })}, ${currency}`;

  if (comparison?.other) {
    return (
      <>
        <PaperTable
          label={label}
          headings={[
            isNet ? 'Net income' : groupingLabels[by],
            'This period',
            ...(isNet || isApart ? [] : ['Share of total']),
            compareLabel(comparison.compare),
            'Difference',
            'In percent',
            ...(isApart ? ['Refunds', 'Refunds, other period'] : []),
            ...(isNet ? [] : ['Lines', 'Lines, other period']),
          ]}
          rows={withoutRefunds.map((row) => {
            const { total, other, amountOf, hasCount } = row;
            const change = changeOfRow(row, report);
            const lines = [total, other].map((figure) =>
              hasCount ? (figure?.count ?? 0).toLocaleString() : '',
            );
            return {
              name: (
                <>
                  {row.name}
                  {row.key && <LeftOutMark count={leftOutInBoth({ ...total, other })} />}
                </>
              ),
              depth: row.level - 1,
              isTotal: row.kind === 'Total',
              cells: [
                money(amountOf(total)),
                ...(isNet || isApart ? [] : [shareOfRow(row)]),
                money(other ? amountOf(other) : 0),
                <Money
                  key="change"
                  amount={change?.amount ?? 0}
                  currency={currency}
                  sign="always"
                />,
                changeText(change?.share ?? null),
                ...(isApart ? [money(total.refunds), money(other?.refunds ?? 0)] : []),
                ...(isNet ? [] : lines),
              ],
            };
          })}
        />
        {by === 'tag' && !isNet && <TagNote />}
      </>
    );
  }

  if (isNet) {
    const averages = span && {
      name: `Average per full ${bucket}`,
      cells: rows.map(({ periods, amountOf }) =>
        money(averageOfRow(periods, report.periods, span, amountOf).amount),
      ),
    };
    return (
      <>
        <PaperTable
          label={label}
          headings={['Period', ...rows.map(({ name }) => name)]}
          rows={[
            ...report.periods.map((period, index) => ({
              name: periodLabel(period),
              cells: rows.map(({ periods, amountOf }) => {
                const figure = periods[index];
                return money(figure ? amountOf(figure) : 0);
              }),
            })),
            {
              name: 'Total',
              isTotal: true,
              cells: rows.map(({ total, amountOf }) => money(amountOf(total))),
            },
            ...(averages ? [averages] : []),
          ]}
        />
        <MatrixNotes report={report} span={span} />
      </>
    );
  }

  const isMatrix = view === 'matrix';
  const shown = isMatrix ? rows : withoutRefunds;
  const leftOutOf = ({ kind, total }: ReportRow) => {
    if (!isMatrix) return leftOutIn(total);
    return kind === 'Refunds' ? total.leftOutRefunds : total.leftOut;
  };
  const nameOf = (row: ReportRow) => ({
    name: (
      <>
        {row.name}
        <LeftOutMark count={leftOutOf(row)} />
      </>
    ),
    depth: row.level - 1,
    isTotal: row.kind === 'Total',
  });
  const totals = (
    <PaperTable
      label={label}
      headings={[
        groupingLabels[by],
        isMatrix ? 'Total' : typeLabels[type],
        ...(isMatrix ? [`Average per full ${bucket}`] : ['Share of total']),
        ...(isApart ? ['Refunds'] : []),
        'Lines',
      ]}
      rows={shown.map((row) => ({
        ...nameOf(row),
        cells: [
          money(row.amountOf(row.total)),
          isMatrix
            ? span
              ? money(averageOfRow(row.periods, report.periods, span, row.amountOf).amount)
              : '–'
            : shareOfRow(row),
          ...(isApart ? [money(row.total.refunds)] : []),
          row.hasCount ? row.total.count.toLocaleString() : '',
        ],
      }))}
    />
  );
  if (!isMatrix) {
    return (
      <>
        {totals}
        {by === 'tag' && <TagNote />}
      </>
    );
  }
  return (
    <>
      {totals}
      {periodChunks(section, report.periods).map(({ start, periods }) => (
        <PaperTable
          key={start}
          label={`${label}, from ${periodLabel(periods[0] ?? '')}`}
          headings={[groupingLabels[by], ...periods.map(periodLabel)]}
          rows={rows.map((row) => ({
            ...nameOf(row),
            cells: row.periods
              .slice(start, start + periods.length)
              .map((figure) => (figure ? money(row.amountOf(figure)) : '–')),
          }))}
        />
      ))}
      <MatrixNotes report={report} span={span} />
    </>
  );
}

const TagNote = () => (
  <p className="text-xs text-muted-foreground">
    A line with several tags is listed under each of them, but counts once in the total.
  </p>
);

/** Splits the periods over as many tables as it takes for the longest amount to fit the paper. */
export function periodChunks(
  { currency, periods: totals, groups }: CurrencyReport,
  periods: readonly string[],
) {
  const amounts = [...totals, ...groups.flatMap((group) => group.periods)];
  const longest = amounts.reduce(
    (length, figure) =>
      figure ? Math.max(length, formatMoney(figure.amount, currency).length) : length,
    0,
  );
  // Twelve columns have room for "-$9,999.99", and six for any amount.
  const size = longest <= 10 ? 12 : 6;
  return Array.from({ length: Math.ceil(periods.length / size) }, (_, index) => ({
    start: index * size,
    periods: periods.slice(index * size, (index + 1) * size),
  }));
}

interface PaperTableProps {
  label: string;
  headings: string[];
  rows: { name: ReactNode; depth?: number; isTotal?: boolean; cells: ReactNode[] }[];
}

/** A plain table: names, then figures. The rows never move, so their place is their key. */
function PaperTable({ label, headings, rows }: PaperTableProps) {
  return (
    <table aria-label={label} className="w-full text-[10px]">
      <thead>
        <tr>
          {headings.map((heading, index) => (
            <th
              key={heading}
              scope="col"
              className={cn(
                'border-b border-input px-1 py-1 align-bottom font-medium text-muted-foreground',
                index === 0 ? 'text-left' : 'text-right',
              )}
            >
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ name, depth = 0, isTotal, cells }, index) => (
          <tr
            // biome-ignore lint/suspicious/noArrayIndexKey: names are not unique, places are
            key={index}
            className={cn('border-b', isTotal && 'border-t border-t-input font-semibold')}
          >
            <th
              scope="row"
              // A long name goes on below itself. The figures beside it have to stay on the paper.
              className={cn(
                'py-1 pr-1.5 text-left wrap-anywhere',
                isTotal ? 'font-semibold' : 'font-normal',
              )}
              style={{ paddingLeft: 6 + depth * 14 }}
            >
              {name}
            </th>
            {cells.map((cell, column) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: as above
              <td key={column} className="px-1 py-1 text-right whitespace-nowrap">
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
