import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { ArrowLeft, ChartColumn, SearchX } from 'lucide-react';
import { type DateRangeSpec, today } from '@/shared/dates';
import {
  type Detail,
  type DetailGrouping,
  type DetailType,
  detailTypes,
  historyRange,
} from '@/shared/detail';
import { none } from '@/shared/filters';
import type { Reference } from '@/shared/reference';
import { ownPrefix } from '@/shared/reports';
import { DateRangePicker } from '@/web/components/date-range-picker';
import { FilterBar } from '@/web/components/filter-bar';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { filterTypes } from '@/web/lib/filter-chips';
import { useReference } from '@/web/lib/reference';
import { type FilterChange, type OwnParams, useUrlFilter } from '@/web/lib/url-filter';
import {
  backLink,
  type DetailItem,
  detailLink,
  findItem,
  readDetailSearch,
  wholeReport,
} from './detail-search';
import { DetailSection, monthsOf } from './detail-section';
import { LeftOutNotice } from './left-out';
import { LinesPanel } from './lines-panel';
import { useDetail } from './queries';
import { Setting } from './report-controls';
import { typeLabels } from './report-search';

/** The page has a control of its own for the dates, and its type stands for the kind. */
const offeredFilters = filterTypes.filter((type) => type !== 'date' && type !== 'kind');
const noneOpen: OwnParams = { currency: undefined, month: undefined };

/** Everything about one category, payee or tag. Give it both parts of the address as its `key`. */
export function DetailPage({ by, detailKey }: { by: string; detailKey: string }) {
  const { data: reference, isError, refetch } = useReference();
  const { back } = useSearch({ from: '/reports/$by/$key' });
  const item = reference && findItem(by, detailKey, reference);
  if (item) return <ItemPage item={item} reference={reference} />;

  const { label, ...link } = backLink(back) ?? { label: 'Go to Reports', to: '/reports' as const };
  return (
    <PageShell title="Detail">
      {reference ? (
        <EmptyState
          icon={SearchX}
          title="Not found"
          description="It may have been deleted, or merged into another one."
          action={
            <Link {...link} className={buttonVariants()}>
              {label}
            </Link>
          }
        />
      ) : isError ? (
        <ErrorState onRetry={() => void refetch()} />
      ) : (
        <LoadingState />
      )}
    </PageShell>
  );
}

function ItemPage({ item, reference }: { item: DetailItem; reference: Reference }) {
  const { by, key, name, parent } = item;
  const state = readDetailSearch(useSearch({ from: '/reports/$by/$key' }));
  const { excluded, back, filter, open } = state;
  const type = item.type ?? state.type;
  const [, change] = useUrlFilter();
  const detail = useDetail({ by, key, type, excluded }, filter);
  const { data } = detail;
  const show = (own: OwnParams) => change((previous) => previous, own);
  const target = { by, key, type, filter, excluded, back };
  const origin = backLink(back);
  return (
    <PageShell
      title={name}
      description={describe(by, key, type)}
      actions={
        origin ? (
          <Link
            to={origin.to}
            search={origin.search}
            className={cn(buttonVariants({ variant: 'outline' }))}
          >
            <ArrowLeft aria-hidden /> {origin.label}
          </Link>
        ) : (
          <Link {...wholeReport(target)} className={cn(buttonVariants({ variant: 'outline' }))}>
            All {type} by {by}
          </Link>
        )
      }
    >
      {parent && (
        <p className="-mt-3 mb-5 text-muted-foreground">
          Part of{' '}
          <Link
            {...detailLink({ ...target, key: parent.id })}
            className="rounded-sm font-medium text-foreground underline decoration-input underline-offset-3 outline-none hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
          >
            {parent.name}
          </Link>
        </p>
      )}
      <DetailControls
        {...{ state, type }}
        isTypeFixed={item.type !== undefined}
        onChange={(next, own) => change(next, { ...own, ...noneOpen })}
      />
      {data ? (
        <div
          // What is still shown belongs to the settings from before.
          inert={detail.isPlaceholderData}
          aria-busy={detail.isPlaceholderData}
          className={cn('space-y-10', detail.isPlaceholderData && 'opacity-60')}
        >
          {data.config.excluded === 'show' && <LeftOutNotice report={data} />}
          {data.currencies.map((section) => (
            <DetailSection
              key={section.currency}
              {...{ item, reference, detail: data, section, target }}
              onOpenMonth={(month) => show({ currency: section.currency, month })}
            />
          ))}
          {data.currencies.length === 0 && (
            <EmptyState
              icon={ChartColumn}
              title="Nothing in these months"
              description={`There is no ${type} here${monthsOf(data)}. Try other dates or fewer filters.`}
            />
          )}
        </div>
      ) : detail.isError ? (
        <ErrorState title="The figures could not load" onRetry={() => void detail.refetch()} />
      ) : (
        <LoadingState label={`Loading ${name}`} />
      )}
      {data && (
        <LinesPanel
          title={name}
          config={data.config}
          // A bar can be of a month that the dates do not have, or have only a part of.
          filter={{ ...filter, dates: chartDates(data) }}
          drill={
            open && { currency: open.currency, period: open.month, group: { keys: [data.key] } }
          }
          onClose={() => show(noneOpen)}
        />
      )}
    </PageShell>
  );
}

function describe(by: DetailGrouping, key: string, type: DetailType): string {
  const what = typeLabels[type];
  if (key === none) return `${what} without a ${by}.`;
  if (key.startsWith(ownPrefix)) return `${what} directly in this category.`;
  if (by === 'category') return `${what} in this category, with everything under it.`;
  if (by === 'tag') return `${what} with this tag.`;
  return type === 'income' ? 'Income from this payee.' : 'Spending at this payee.';
}

/** The dates of all the bars. */
function chartDates({ range }: Detail): DateRangeSpec {
  const { from, to } = historyRange({ from: range.from, to: range.to ?? today() }, today());
  return from ? { kind: 'fixed', from, to } : { kind: 'all' };
}

interface DetailControlsProps {
  state: ReturnType<typeof readDetailSearch>;
  type: DetailType;
  /** Whether the category says which type it is, so that there is nothing to choose. */
  isTypeFixed: boolean;
  onChange: (change: FilterChange, own?: OwnParams) => void;
}

function DetailControls({ state, type, isTypeFixed, onChange }: DetailControlsProps) {
  const { dates, ...others } = state.filter;
  const set = (own: OwnParams) => onChange((previous) => previous, own);
  return (
    <section aria-label="Detail settings" className="mb-6 space-y-4">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3 *:min-w-0">
        <Setting label="Dates">
          <div className="w-60 max-w-full">
            <DateRangePicker
              label="Dates"
              allowAny={false}
              value={dates}
              onChange={(next) =>
                onChange((previous) => ({ ...previous, dates: next ?? undefined }))
              }
            />
          </div>
        </Setting>
        {!isTypeFixed && (
          <Setting label="Show">
            <SegmentedControl
              label="Show"
              options={detailTypes.map((value) => ({ value, label: typeLabels[value] }))}
              value={type}
              onChange={(next) => set({ type: next })}
            />
          </Setting>
        )}
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the control */}
        <label className="flex h-8 cursor-pointer items-center gap-2">
          <Switch
            checked={state.excluded === 'show'}
            onCheckedChange={(isOn) => set({ excluded: isOn ? 'show' : undefined })}
          />
          Count what is left out of reports
        </label>
      </div>
      <FilterBar
        value={others}
        onChange={(change) =>
          onChange((previous) => {
            const { dates: kept, ...rest } = previous;
            const next = typeof change === 'function' ? change(rest) : change;
            return { ...next, ...(kept && { dates: kept }) };
          })
        }
        types={offeredFilters}
      />
    </section>
  );
}
