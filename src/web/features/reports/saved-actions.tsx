import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { cn } from 'cn';
import { Bookmark, ChevronDown, Download } from 'lucide-react';
import { useState } from 'react';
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
import { invalidate } from '@/web/lib/invalidation';
import { exportUrl, savedReportsQuery } from './queries';
import { isSameReport, type ReportSearch, type ReportState, searchFor } from './report-search';

const param = (id: string) => ({ param: { id } });

/** Sends a change to the saved reports: `change.mutate(() => send(…))`. */
function useSavedChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    // Waited for, so that the page knows a new report by the time it opens it.
    onSuccess: () => invalidate(client, 'reports'),
  });
}
const showError = ({ message }: Error) => void toast.error(message);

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
  save: (values: z.infer<typeof formSchema>) => Promise<{ id: string } | null>;
  /** Gets the id of a new report. */
  onSaved?: (id: string) => void;
}

/** Asks for the name of a report. Give it another `key` each time it opens. */
function SaveDialog({ title, name, pinned, save, onSaved, ...dialog }: SaveDialogProps) {
  const { register, handleSubmit, formState, watch, setValue } = useForm({
    defaultValues: { name, pinned },
    resolver: zodResolver(formSchema),
  });
  const change = useSavedChange();
  const isTaken = change.error instanceof ApiError && change.error.code === 'name_taken';
  const submit = handleSubmit((values) => {
    let id: string | undefined;
    change.mutate(
      async () => {
        id = (await save(values))?.id;
      },
      {
        onSuccess: () => {
          dialog.onOpenChange(false);
          if (id) onSaved?.(id);
        },
      },
    );
  });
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

/** What can be done to a saved report wherever it is listed: the items for a menu, and their dialogs. */
export function useSavedReportMenu(report: SavedReport | undefined, onDeleted?: () => void) {
  const [shown, setShown] = useState<{ name: Shown; isOpen: boolean; key: number }>();
  const change = useSavedChange();
  const { data: list = [] } = useQuery(savedReportsQuery);
  const navigate = useNavigate();
  const open = (name: Shown) =>
    setShown((current) => ({ name, isOpen: true, key: (current?.key ?? 0) + 1 }));
  const update = (json: SavedReportUpdate, done: string) =>
    report &&
    change.mutate(() => send(api.reports.saved[':id'].$patch({ ...param(report.id), json })), {
      onSuccess: () => toast.success(done),
      onError: showError,
    });
  const create = (json: { name: string; pinned: boolean; config: SavedReportConfig }) =>
    send(api.reports.saved.$post({ json }));

  const props = {
    open: shown?.isOpen ?? false,
    onOpenChange: (isOpen: boolean) => setShown((current) => current && { ...current, isOpen }),
  };
  const names = list.map(({ name }) => name);
  return {
    open,
    update,
    isPending: change.isPending,
    items: report && (
      <>
        <DropdownMenuItem onClick={() => open('rename')}>Rename…</DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            update(
              { pinned: !report.pinned },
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
              if (!config) return;
              change.mutate(() => create({ name, pinned: false, config }), {
                onSuccess: () => toast.success(`Saved as ${name}`),
                onError: showError,
              });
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
            title={report ? 'Save as a new report' : 'Save this report'}
            name={report ? copyName(report.name, names) : ''}
            pinned={false}
            save={(values) => create({ ...values, config })}
            onSaved={(saved) =>
              void navigate({
                to: '/reports',
                search: searchFor(config, saved),
                resetScroll: false,
              })
            }
          />
        )}
        {shown?.name === 'rename' && report && (
          <SaveDialog
            key={shown.key}
            {...props}
            title="Rename the report"
            name={report.name}
            pinned={report.pinned}
            save={(json) => send(api.reports.saved[':id'].$patch({ ...param(report.id), json }))}
          />
        )}
        {shown?.name === 'delete' && report && (
          <ConfirmDialog
            {...props}
            title={`Delete ${report.name}?`}
            description="Only the saved settings go. Your transactions stay as they are."
            confirmLabel="Delete report"
            destructive
            pending={change.isPending}
            onConfirm={() =>
              change.mutate(() => send(api.reports.saved[':id'].$delete(param(report.id))), {
                onSuccess: () => {
                  toast.success(`${report.name} is deleted`);
                  props.onOpenChange(false);
                  onDeleted?.();
                },
                onError: showError,
              })
            }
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
}

/** The buttons of the report page: the list of saved ones, saving, and taking it elsewhere. */
export function ReportActions({ search, state, saved }: ReportActionsProps) {
  const navigate = useNavigate();
  const go = (search: ReportSearch) =>
    void navigate({ to: '/reports', search, resetScroll: false });
  const menu = useSavedReportMenu(saved, () => go({ ...search, saved: undefined }));
  const isChanged =
    saved !== undefined && !(saved.config && isSameReport(saved.config, state.saved));
  const { config, filter } = state;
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
          <DropdownMenuItem render={<a href={exportUrl(config, filter, 'flat')} download />}>
            CSV, a row per {config.type === 'net' ? 'total' : 'group'} and {config.bucket}
          </DropdownMenuItem>
          <DropdownMenuItem render={<a href={exportUrl(config, filter, 'nested')} download />}>
            CSV, a column per {config.bucket}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem render={<Link to="/reports/print" search={search} />}>
            Print view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {!saved && <Button onClick={() => menu.open('create')}>Save…</Button>}
      {saved && (
        <>
          {isChanged && (
            <Button
              disabled={menu.isPending}
              onClick={() => menu.update({ config: state.saved }, `${saved.name} is saved`)}
            >
              Save changes
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              This report <ChevronDown aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {isChanged && saved.config && (
                <DropdownMenuItem
                  onClick={() => saved.config && go(searchFor(saved.config, saved.id))}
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
    <nav aria-label="Pinned reports" className="mb-5 flex flex-wrap gap-2">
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
