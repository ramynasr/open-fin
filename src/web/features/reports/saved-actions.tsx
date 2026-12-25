import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { cn } from 'cn';
import { Bookmark, ChevronDown, Download } from 'lucide-react';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { foldName } from '@/shared/names';
import { recordName } from '@/shared/records';
import type { SavedReport, SavedReportConfig, SavedReportUpdate } from '@/shared/saved-reports';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { Input } from '@/web/components/ui/input';
import { ApiError, api, send } from '@/web/lib/api';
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

const formSchema = z.object({ name: recordName, pinned: z.boolean() });

interface SaveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  name: string;
  pinned: boolean;
  /** Until this is done the dialog stays open, and the page behind it is up to date by then. */
  save: (values: z.infer<typeof formSchema>) => Promise<unknown>;
  finalFocus?: () => HTMLElement | null;
}

/** Asks for the name of a report. Give it another `key` each time it opens. */
function SaveDialog({ title, name, pinned, save, ...dialog }: SaveDialogProps) {
  const { register, handleSubmit, formState, watch, setValue } = useForm({
    defaultValues: { name, pinned },
    resolver: zodResolver(formSchema),
  });
  const { change } = useSavedChange();
  const isTaken = change.error instanceof ApiError && change.error.code === 'name_taken';
  const submit = handleSubmit((values) =>
    change.mutate(() => save(values), { onSuccess: () => dialog.onOpenChange(false) }),
  );
  return (
    <FormDialog
      {...dialog}
      title={title}
      size="sm"
      onSubmit={submit}
      pending={change.isPending}
      dirty={formState.isDirty}
      errors={change.error && !isTaken ? [change.error.message] : []}
    >
      <Field
        label="Name"
        error={formState.errors.name?.message ?? (isTaken && change.error?.message)}
      >
        {(tied) => <Input autoComplete="off" {...register('name')} {...tied} />}
      </Field>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the control */}
      <label className="flex items-center gap-2">
        <Checkbox
          checked={watch('pinned')}
          onCheckedChange={(isOn) => setValue('pinned', isOn, { shouldDirty: true })}
        />
        Pin it to the top of Reports
      </label>
    </FormDialog>
  );
}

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
          <SaveDialog
            key={shown.key}
            {...props}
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
          <SaveDialog
            key={shown.key}
            {...props}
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
