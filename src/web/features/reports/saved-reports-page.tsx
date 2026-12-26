import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { cn } from 'cn';
import { Bookmark } from 'lucide-react';
import { useMemo } from 'react';
import type { SavedReport } from '@/shared/saved-reports';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { describeRange } from '@/web/lib/date-text';
import { RowMenu } from '../records/parts';
import { savedReportsQuery } from './queries';
import { describeReport, type ReportSearch, searchFor } from './report-search';
import { useSavedReportMenu } from './saved-actions';

const starts: { name: string; about: string; search: ReportSearch }[] = [
  { name: 'Spending', about: 'Where last month’s money went', search: {} },
  {
    name: 'Spending by month',
    about: 'Each category, month by month',
    search: { view: 'matrix' },
  },
  {
    name: 'Income by month',
    about: 'What came in, and from where',
    search: { type: 'income', view: 'matrix' },
  },
  { name: 'Net income', about: 'What was left each month', search: { type: 'net' } },
];

const listId = 'your-reports';
const unreadable = 'What was saved can no longer be read. Delete it, or save it anew.';
const datesOf = ({ config }: SavedReport) => (config ? describeRange(config.filter.dates) : '');

/** The home of reports: places to start from, and what the owner saved. */
export function SavedReportsPage() {
  const { data, isPending, isError, refetch } = useQuery(savedReportsQuery);
  const navigate = useNavigate();
  const columns = useMemo<DataColumn<SavedReport>[]>(
    () => [
      { id: 'name', header: 'Name', value: ({ name }) => name, cell: nameCell, width: 220 },
      {
        id: 'about',
        header: 'Shows',
        cell: ({ config }) => (config ? describeReport(config) : unreadable),
        width: 260,
      },
      { id: 'dates', header: 'Dates', cell: datesOf, width: 180 },
      {
        id: 'actions',
        header: 'Actions',
        align: 'end',
        width: 80,
        cell: (report) => <Actions report={report} />,
      },
    ],
    [],
  );
  return (
    <PageShell
      title="Saved reports"
      description="Open one and it is up to date: dates such as “recent 12 months” move along."
    >
      <section aria-label="Start a new report" className="mb-8">
        <h2 className="mb-3 text-base">Start a new report</h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {starts.map(({ name, about, search }) => (
            <li key={name}>
              <Link
                to="/reports"
                search={search}
                className="block h-full rounded-xl border bg-card px-4 py-3 outline-none hover:border-input focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="block font-medium">{name}</span>
                <span className="text-muted-foreground">{about}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {/* Takes the focus from the row of a report that was deleted. */}
      <h2 id={listId} tabIndex={-1} className="mb-3 text-base outline-none">
        Your reports
      </h2>
      <DataTable
        label="Your saved reports"
        rows={data ?? []}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={({ name }) => name}
        getSection={({ pinned }) =>
          data?.some((report) => report.pinned)
            ? pinned
              ? { key: 'pinned', label: 'Pinned', pinned: true }
              : { key: 'others', label: 'Not pinned' }
            : null
        }
        onRowActivate={({ id, config }) => {
          if (config) void navigate({ to: '/reports', search: searchFor(config, id) });
        }}
        loading={isPending}
        error={
          isError &&
          !data && <ErrorState title="Your reports could not load" onRetry={() => void refetch()} />
        }
        empty={
          <EmptyState
            icon={Bookmark}
            title="No saved reports yet"
            description="Set up a report the way you like it, then press Save. It is listed here from then on."
            action={
              <Link to="/reports" className={cn(buttonVariants({ variant: 'outline' }))}>
                Go to Reports
              </Link>
            }
          />
        }
        renderCard={(report) => (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex font-medium">{nameCell(report)}</div>
              <div className="text-xs text-muted-foreground">
                {report.config
                  ? `${describeReport(report.config)}. ${datesOf(report)}`
                  : unreadable}
              </div>
            </div>
            <Actions report={report} />
          </div>
        )}
      />
    </PageShell>
  );
}

const nameCell = ({ id, name, config }: SavedReport) =>
  config ? (
    <Link
      to="/reports"
      search={searchFor(config, id)}
      className="tap-text min-w-0 truncate rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {name}
    </Link>
  ) : (
    <span className="min-w-0 truncate">{name}</span>
  );

function Actions({ report }: { report: SavedReport }) {
  const { items, dialogs } = useSavedReportMenu(report, {
    focusAfterDelete: () => document.getElementById(listId),
  });
  return (
    <>
      <RowMenu name={report.name}>{items}</RowMenu>
      {dialogs()}
    </>
  );
}
