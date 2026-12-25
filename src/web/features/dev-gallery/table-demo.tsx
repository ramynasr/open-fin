import { cn } from 'cn';
import { useCallback, useMemo, useState } from 'react';
import { type DataColumn, DataTable, type SortState } from '@/web/components/data-table';
import { InlineEdit } from '@/web/components/inline-edit';
import { SegmentedControl } from '@/web/components/segmented-control';
import { ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { noRows, type RowSelection } from '@/web/lib/row-selection';
import { type DemoRow, demoRows, formatCents } from './demo-data';

const BATCH = 200;
const states = [
  { value: 'batches', label: 'In batches' },
  { value: 'all', label: 'All 5,000' },
  { value: 'loading', label: 'Loading' },
  { value: 'empty', label: 'Empty' },
  { value: 'error', label: 'Error' },
] as const;
const densities = [
  { value: 'compact', label: 'Compact' },
  { value: 'normal', label: 'Normal' },
  { value: 'comfortable', label: 'Comfortable' },
] as const;

const Amount = ({ cents }: { cents: number }) => (
  <span className={cn(cents > 0 && 'text-money-in')}>{formatCents(cents)}</span>
);

const monthName = new Intl.DateTimeFormat('en-CA', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Month headings only make sense while the rows are in date order. */
function sectionOf({ date, pending }: DemoRow, sort: SortState | null) {
  if (sort?.id !== 'date') return null;
  if (pending) return { key: 'pending', label: 'Pending', pinned: true };
  return { key: date.slice(0, 7), label: monthName.format(new Date(date)) };
}

export function TableDemo() {
  const [state, setState] = useState<(typeof states)[number]['value']>('batches');
  const [density, setDensity] = useState<(typeof densities)[number]['value']>('normal');
  const [selection, setSelection] = useState<RowSelection>(noRows);
  const [loaded, setLoaded] = useState(BATCH);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [opened, setOpened] = useState('nothing yet');

  const rows = useMemo(
    () => (state === 'empty' ? [] : state === 'all' ? demoRows : demoRows.slice(0, loaded)),
    [state, loaded],
  );
  const columns = useMemo<DataColumn<DemoRow>[]>(
    () => [
      { id: 'date', header: 'Date', value: (row) => row.date, sortDescFirst: true, width: 120 },
      { id: 'payee', header: 'Payee', value: (row) => row.payee, hideable: false },
      { id: 'category', header: 'Category', value: (row) => row.category },
      {
        id: 'note',
        header: 'Note',
        cell: ({ id }) => (
          <InlineEdit
            label="Note"
            value={notes[id] ?? ''}
            onCommit={(note) => setNotes((all) => ({ ...all, [id]: note }))}
          />
        ),
      },
      { id: 'account', header: 'Account', value: (row) => row.account, defaultHidden: true },
      {
        id: 'amount',
        header: 'Amount',
        value: (row) => row.amount,
        cell: ({ amount }) => <Amount cents={amount} />,
        numeric: true,
        width: 130,
        footer: formatCents(rows.reduce((sum, { amount }) => sum + amount, 0)),
      },
    ],
    [notes, rows],
  );
  const loadMore = useCallback(() => {
    setLoadingMore(true);
    setTimeout(() => {
      setLoaded((count) => count + BATCH);
      setLoadingMore(false);
    }, 400);
  }, []);
  const hasMore = state === 'batches' && loaded < demoRows.length;

  return (
    <DataTable
      label="Demo transactions"
      rows={rows}
      columns={columns}
      getRowId={(row) => row.id}
      getRowLabel={(row) => `${row.payee}, ${row.date}`}
      defaultSort={{ id: 'date', desc: true }}
      getSection={sectionOf}
      getSubRows={(row) => row.parts}
      selection={{
        value: selection,
        onChange: setSelection,
        matchingCount: demoRows.length,
        actions: (
          <Button size="sm" onClick={() => setSelection(noRows)}>
            Mark reviewed
          </Button>
        ),
      }}
      onRowActivate={(row) => setOpened(row.payee)}
      more={hasMore ? (loadingMore ? 'loading' : 'idle') : undefined}
      onEndReached={loadMore}
      loading={state === 'loading'}
      error={
        state === 'error' && (
          <ErrorState title="Transactions could not load" onRetry={() => setState('batches')} />
        )
      }
      columnsKey="gallery"
      density={density}
      className="max-h-120"
      toolbar={
        <>
          <SegmentedControl
            label="Table state"
            options={states}
            value={state}
            onChange={setState}
          />
          <SegmentedControl
            label="Row height"
            options={densities}
            value={density}
            onChange={setDensity}
          />
        </>
      }
      footer={<span role="status">Last opened: {opened}</span>}
      renderCard={(row) => (
        <div className="flex justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate font-medium">{row.payee}</div>
            <div className="text-xs text-muted-foreground">
              {row.date} · {row.category}
            </div>
          </div>
          <Amount cents={row.amount} />
        </div>
      )}
    />
  );
}
