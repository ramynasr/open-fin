import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowUpRight, ReceiptText, SearchX } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { filterToParams } from '@/shared/filters';
import type { PlanDrill, PlanRegister } from '@/shared/plan';
import type { PlanLine } from '@/shared/plan-api';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { FailedRefresh, RefreshNotices } from '@/web/components/figures';
import { Money } from '@/web/components/money';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/web/components/ui/sheet';
import { categoryText, payeeOf } from '@/web/features/reports/lines-panel';
import { ApiError } from '@/web/lib/api';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { moreRows } from '@/web/lib/more-rows';
import { plural } from '@/web/lib/plural';
import { useReference } from '@/web/lib/reference';
import { useToday } from '@/web/lib/today';
import { useOnePress } from '@/web/lib/use-one-press';
import { planLinesOptions, usePlanChange } from './queries';

export interface Opened {
  /** The month of the plan. */
  month: string;
  drill: PlanDrill;
  title: string;
  /** A link to the register for these lines, if the plan has one. */
  register: PlanRegister | null;
}

/** The lines behind one figure of the plan. It is closed while `opened` is null. */
export function LinesPanel({
  opened,
  onClose,
  finalFocus,
}: {
  opened: Opened | null;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  // What was open stays in the panel while it slides out.
  const last = useRef<Opened | null>(null);
  if (opened) last.current = opened;
  return (
    <Sheet open={opened !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        finalFocus={finalFocus}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"
      >
        {last.current && <Lines {...last.current} />}
      </SheetContent>
    </Sheet>
  );
}

function Lines({ month, drill, title, register }: Opened) {
  const lines = useInfiniteQuery(planLinesOptions(useToday(), month, drill));
  const { currency, section } = drill;
  const first = lines.data?.pages[0];
  const rows = useMemo(() => lines.data?.pages.flatMap(({ items }) => items) ?? [], [lines.data]);
  const { data: reference } = useReference();
  const mark = usePlanChange();
  const { press } = useOnePress();
  // The key in a link is of nothing. Asking again would give the same.
  const isMissing = lines.error instanceof ApiError && [400, 404].includes(lines.error.status);
  const isMarkable = section === 'planned' || section === 'other';

  const columns = useMemo(() => {
    const names = new Map(reference?.categories.map(({ id, name }) => [id, name]));
    const nameOf = ({ categoryId }: PlanLine) => categoryText(names, categoryId);
    const amount = (line: PlanLine) => (
      <span className="inline-flex flex-col items-end">
        <Money amount={line.amount} currency={line.currency} tone="direction" />
        {line.fromGoals > 0 && (
          <span className="text-xs text-muted-foreground">
            <Money amount={line.fromGoals} currency={line.currency} /> from a goal
          </span>
        )}
        {line.toGoals > 0 && (
          <span className="text-xs text-muted-foreground">
            <Money amount={line.toGoals} currency={line.currency} /> counts under goals
          </span>
        )}
      </span>
    );
    const markAsBill = (line: PlanLine) => (
      <Button
        variant="outline"
        size="sm"
        tabIndex={-1}
        aria-keyshortcuts="B"
        title="Count as a bill (B)"
        aria-label={`Count ${payeeOf(line)} as a bill`}
        disabled={mark.isPending}
        onClick={() =>
          press(() =>
            mark.mutate({
              ...{ kind: 'mark', transactionId: line.transactionId },
              json: { section: 'bill', before: line.planSection },
              done: `${payeeOf(line)} counts as a bill`,
              failed: `${payeeOf(line)} does not count as a bill`,
            }),
          )
        }
      >
        Bill
      </Button>
    );
    const list: DataColumn<PlanLine>[] = [
      { id: 'date', header: 'Date', width: 110, cell: ({ date }) => formatDate(date) },
      { id: 'payee', header: 'Payee', cell: payeeOf },
      { id: 'category', header: 'Category', cell: nameOf },
      { id: 'amount', header: 'Amount', width: 130, numeric: true, cell: amount },
    ];
    if (isMarkable) {
      list.push({
        ...{ id: 'mark', header: 'Count as', width: 90 },
        cell: (line) => line.canBeBill && markAsBill(line),
      });
    }
    const card = (line: PlanLine) => (
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate">{payeeOf(line)}</div>
          <div className="truncate text-xs text-muted-foreground">
            {formatDate(line.date)}, {nameOf(line)}
          </div>
        </div>
        {amount(line)}
        {line.canBeBill && markAsBill(line)}
      </div>
    );
    return { list, card };
  }, [reference, isMarkable, mark.isPending, mark.mutate, press]);

  return (
    <>
      <div className="space-y-1 border-b px-5 py-4 pr-12">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>
          {formatMonth(section === 'average' && drill.key ? drill.key : month)}
        </SheetDescription>
        {first && (
          <p className="flex items-baseline gap-2">
            <Money
              amount={first.total.amount}
              currency={currency}
              className="text-xl font-semibold"
            />
            <span className="text-muted-foreground">
              {section === 'income' ? 'came in' : 'went out'}, {plural(first.total.count, 'line')}
            </span>
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <RefreshNotices>
          <FailedRefresh of={[lines]} />
          <DataTable
            label={`Lines of ${title}`}
            rows={rows}
            columns={columns.list}
            getRowId={({ id }) => id}
            getRowLabel={payeeOf}
            density="comfortable"
            keyHelp={isMarkable ? 'B counts the line as a bill.' : undefined}
            loading={lines.isPending}
            error={
              lines.isError &&
              !lines.data &&
              (isMissing ? (
                <EmptyState
                  icon={SearchX}
                  title="Nothing is under this link"
                  description="What it was for may have been deleted, or the link is not complete."
                />
              ) : (
                <ErrorState
                  title="The lines could not load"
                  error={lines.error}
                  onRetry={() => void lines.refetch()}
                />
              ))
            }
            empty={
              <EmptyState
                icon={ReceiptText}
                title="No transactions here"
                description="Nothing has come in or gone out for this figure."
              />
            }
            more={moreRows(lines)}
            onEndReached={() => void lines.fetchNextPage()}
            renderCard={columns.card}
            className="max-h-[calc(100dvh-14rem)]"
          />
        </RefreshNotices>
      </div>
      {register && first && first.total.count > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t bg-muted/50 px-5 py-3">
          <Link
            to="/transactions"
            // The register keeps its filter under the same names.
            search={filterToParams(register.filter) as never}
            className={cn(buttonVariants({ variant: 'outline' }))}
          >
            Open in Transactions <ArrowUpRight aria-hidden />
          </Link>
          <p className="text-xs text-muted-foreground">
            {register.isExact
              ? 'That list shows splits whole.'
              : 'That list also has lines or amounts that do not count here.'}
          </p>
        </div>
      )}
    </>
  );
}
