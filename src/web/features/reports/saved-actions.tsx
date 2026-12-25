import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { cn } from 'cn';
import { Bookmark, CalendarRange, ChevronDown, Download } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { foldName } from '@/shared/names';
import type { SavedReport, SavedReportConfig, SavedReportUpdate } from '@/shared/saved-reports';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { NameDialog } from '@/web/components/name-dialog';
import { Button, buttonVariants } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { api, send } from '@/web/lib/api';
import { exportUrl, savedReportsQuery } from './queries';
import { isSameReport, type ReportSearch, type ReportState, searchFor } from './report-search';

const param = (id: string) => ({ param: { id } });

/**
 * Sends a change to the saved reports: `change.mutate(async () => { await send(…); await refresh(); })`.
 * Only their list is read again. No figure changes with it, and a page must not wait for one.
 */
function useSavedChange() {
  const client = useQueryClient();
  const change = useMutation({ mutationFn: (request: () => Promise<unknown>) => request() });
  const refresh = () => client.invalidateQueries({ queryKey: savedReportsQuery.queryKey });
  return { change, refresh };
}
const showError = ({ message }: Error) => void toast.error(message);

/**
 * Whether the page still shows this report, or a new one without an id. The owner may have gone
 * elsewhere while a request was under way, and must not be taken back.
 */
function useIsStillOpen() {
  const router = useRouter();
  return (id: string | undefined) => {
    const { pathname, search } = router.latestLocation;
    return pathname === '/reports' && (search as ReportSearch).saved === id;
  };
}

/** The saved report a page was opened from, once the list is there. */
export function useOpenReport(id: string | undefined) {
  const { data } = useQuery(savedReportsQuery);
  const saved = data?.find((report) => report.id === id);
  return { saved, isMissing: Boolean(id && data && !saved) };
}

/** "Tea copy", or "Tea copy 2" when that is there already. */
export function copyName(name: string, taken: readonly string[]): string {
  const keys = new Set(taken.map(foldName));
  for (let count = 1; ; count += 1) {
    const ending = count === 1 ? ' copy' : ` copy ${count}`;
    const copy = name.slice(0, 80 - ending.length) + ending;
    if (!keys.has(foldName(copy))) return copy;
  }
}

const pinLabel = 'Pin it to the top of Reports';

type Shown = 'create' | 'rename' | 'delete';

interface ShownDialog {
  name: Shown;
  report?: SavedReport;
  isOpen: boolean;
  key: number;
}
interface MenuOptions {
  /** Where the focus goes once a dialog closes, when not back to what opened it. */
  finalFocus?: () => HTMLElement | null;
  /** The same for a deletion, which may take what opened it along. */
  focusAfterDelete?: () => HTMLElement | null;
  /** Leaves the report before the list is without it. */
  onDeleted?: () => Promise<unknown>;
}

/** What can be done to a saved report wherever it is listed: the items for a menu, and their dialogs. */
export function useSavedReportMenu(
  report: SavedReport | undefined,
  { finalFocus, focusAfterDelete = finalFocus, onDeleted }: MenuOptions = {},
) {
  // With the report as it was: a dialog is still there when its report is not.
  const [shown, setShown] = useState<ShownDialog>();
  const isDeleted = useRef(false);
  const { change, refresh } = useSavedChange();
  const { data: list = [] } = useQuery(savedReportsQuery);
  const navigate = useNavigate();
  const isStillOpen = useIsStillOpen();
  const names = list.map(({ name }) => name);

  const open = (name: Shown) =>
    setShown((current) => ({ name, report, isOpen: true, key: (current?.key ?? 0) + 1 }));
  /** Says how it went wherever the owner is by then. `onDone` is only for a page that is still there. */
  const run = (request: () => Promise<unknown>, done: string, onDone?: () => void) =>
    change.mutate(
      async () => {
        try {
          await request();
        } catch (error) {
          showError(error as Error);
          throw error;
        }
        toast.success(done);
      },
      { onSuccess: onDone },
    );
  const patch = async (id: string, json: SavedReportUpdate) => {
    await send(api.reports.saved[':id'].$patch({ ...param(id), json }));
    await refresh();
  };
  const create = async (json: { name: string; pinned: boolean; config: SavedReportConfig }) => {
    const { id } = await send(api.reports.saved.$post({ json }));
    await refresh();
    return id;
  };

  const props = {
    open: shown?.isOpen ?? false,
    onOpenChange: (isOpen: boolean) => setShown((current) => current && { ...current, isOpen }),
  };
  return {
    open,
    update: (json: SavedReportUpdate, done: string, onDone?: () => void) =>
      report && run(() => patch(report.id, json), done, onDone),
    isPending: change.isPending,
    items: report && (
      <>
        <DropdownMenuItem onClick={() => open('rename')}>Rename…</DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            run(
              () => patch(report.id, { pinned: !report.pinned }),
              report.pinned ? `${report.name} is no longer pinned` : `${report.name} is pinned`,
            )
          }
        >
          {report.pinned ? 'Unpin' : 'Pin'}
        </DropdownMenuItem>
        {report.config && (
          <DropdownMenuItem
            onClick={() => {
              const { config } = report;
              const name = copyName(report.name, names);
              if (config) run(() => create({ name, pinned: false, config }), `Saved as ${name}`);
            }}
          >
            Duplicate
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => open('delete')}>
          Delete…
        </DropdownMenuItem>
      </>
    ),
    /** Put this outside the menu, which goes away as one opens. `config` is what "Save" stores. */
    dialogs: (config?: SavedReportConfig) => (
      <>
        {shown?.name === 'create' && config && (
          <NameDialog
            key={shown.key}
            {...props}
            pinLabel={pinLabel}
            finalFocus={finalFocus}
            title={shown.report ? 'Save as a new report' : 'Save this report'}
            name={shown.report ? copyName(shown.report.name, names) : ''}
            pinned={false}
            save={async (values) => {
              const id = await create({ ...values, config });
              if (!isStillOpen(shown.report?.id)) return;
              await navigate({
                to: '/reports',
                search: searchFor(config, id),
                resetScroll: false,
              });
            }}
          />
        )}
        {shown?.name === 'rename' && shown.report && (
          <NameDialog
            key={shown.key}
            {...props}
            pinLabel={pinLabel}
            finalFocus={finalFocus}
            title="Rename the report"
            name={shown.report.name}
            pinned={shown.report.pinned}
            save={(json) => (shown.report ? patch(shown.report.id, json) : Promise.resolve())}
          />
        )}
        {shown?.name === 'delete' && shown.report && (
          <ConfirmDialog
            {...props}
            finalFocus={() => (isDeleted.current ? focusAfterDelete : finalFocus)?.() ?? null}
            title={`Delete ${shown.report.name}?`}
            description="Only the saved settings go. Your transactions stay as they are."
            confirmLabel="Delete report"
            destructive
            pending={change.isPending}
            onConfirm={() => {
              const { id, name } = shown.report as SavedReport;
              run(
                async () => {
                  await send(api.reports.saved[':id'].$delete(param(id)));
                  await onDeleted?.();
                  isDeleted.current = true;
                  void refresh();
                },
                `${name} is deleted`,
                () => props.onOpenChange(false),
              );
            }}
          />
        )}
      </>
    ),
  };
}

interface ReportActionsProps {
  search: ReportSearch;
  state: ReportState;
  saved: SavedReport | undefined;
  /** Whether the report has two periods side by side, which its files then have as well. */
  isCompared: boolean;
}

/** The buttons of the report page: the list of saved ones, saving, and taking it elsewhere. */
export function ReportActions({ search, state, saved, isCompared }: ReportActionsProps) {
  const navigate = useNavigate();
  const go = (search: ReportSearch) => navigate({ to: '/reports', search, resetScroll: false });
  const isStillOpen = useIsStillOpen();
  // Saving and deleting change which of these buttons there are. One of the two always is.
  const menuButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const changesButton = useRef<HTMLButtonElement>(null);
  const menu = useSavedReportMenu(saved, {
    finalFocus: () => menuButton.current ?? saveButton.current,
    onDeleted: async () => {
      if (isStillOpen(saved?.id)) await go({ ...search, saved: undefined });
    },
  });
  /** "Save changes" goes away once they are saved. The owner may have gone on to something else. */
  function keepFocus() {
    const { activeElement } = document;
    if (activeElement === document.body || activeElement === changesButton.current) {
      menuButton.current?.focus();
    }
  }
  const isChanged =
    saved !== undefined && !(saved.config && isSameReport(saved.config, state.saved));
  const { type, bucket } = state.config;
  return (
    <>
      <Link to="/reports/summary" className={cn(buttonVariants({ variant: 'outline' }))}>
        <CalendarRange aria-hidden /> Monthly summary
      </Link>
      <Link to="/reports/saved" className={cn(buttonVariants({ variant: 'outline' }))}>
        <Bookmark aria-hidden /> Saved reports
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" />}>
          <Download aria-hidden /> Export <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem render={<a href={exportUrl(state, 'flat')} download />}>
            CSV, a row per {type === 'net' ? 'total' : 'group'} and {isCompared ? 'period' : bucket}
          </DropdownMenuItem>
          <DropdownMenuItem render={<a href={exportUrl(state, 'nested')} download />}>
            {isCompared ? 'CSV, both periods in a row' : `CSV, a column per ${bucket}`}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/reports/print" search={search} />}>
            Print view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {!saved && (
        <Button ref={saveButton} onClick={() => menu.open('create')}>
          Save…
        </Button>
      )}
      {saved && (
        <>
          {isChanged && (
            <Button
              ref={changesButton}
              disabled={menu.isPending}
              onClick={() =>
                menu.update({ config: state.saved }, `${saved.name} is saved`, keepFocus)
              }
            >
              Save changes
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button ref={menuButton} variant="outline" />}>
              This report <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {isChanged && saved.config && (
                <DropdownMenuItem
                  onClick={() => saved.config && void go(searchFor(saved.config, saved.id))}
                >
                  Undo changes
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => menu.open('create')}>Save as new…</DropdownMenuItem>
              {menu.items}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      {menu.dialogs(state.saved)}
    </>
  );
}

/** Links to the pinned reports, above the one that is open. */
export function PinnedReports({ openId }: { openId: string | undefined }) {
  const { data = [] } = useQuery(savedReportsQuery);
  const pinned = data.filter(({ pinned, config }) => pinned && config);
  if (pinned.length === 0) return null;
  return (
    <nav aria-label="Pinned reports" className="print:hidden mb-5 flex flex-wrap gap-2">
      {pinned.map(({ id, name, config }) => (
        <Link
          key={id}
          to="/reports"
          search={config ? searchFor(config, id) : {}}
          activeOptions={{ exact: true, includeSearch: true }}
          aria-current={id === openId ? 'page' : undefined}
          className={cn(
            buttonVariants({ variant: id === openId ? 'secondary' : 'outline', size: 'sm' }),
            'max-w-60',
          )}
        >
          <span className="truncate">{name}</span>
        </Link>
      ))}
    </nav>
  );
}
