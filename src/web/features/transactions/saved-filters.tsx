import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bookmark, ChevronDown, Ellipsis, Pin } from 'lucide-react';
import { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { recordName } from '@/shared/records';
import type { SavedFilter, SavedFilterUpdate } from '@/shared/saved-filters';
import type { SearchNames } from '@/shared/search/names';
import { printSearch } from '@/shared/search/print';
import type { RegisterFilter } from '@/shared/transactions';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Button } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/web/components/ui/dialog';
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
import { paramsOf, savedFiltersQuery } from './queries';
import { useSearchNames } from './search-names';

const keyOf = (filter: RegisterFilter) => JSON.stringify(paramsOf(filter));
const unreadable =
  'This filter can no longer be read. Replace it with the current one, or delete it.';

/** Sends a change to the saved filters: `change.mutate(() => send(…))`. */
function useSavedChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: () => Promise<unknown>) => request(),
    onSuccess: () => invalidate(client, 'transactions'),
  });
}

interface SavedFiltersProps {
  /** The filter of the page, which is what gets saved. */
  value: RegisterFilter;
  onApply: (filter: RegisterFilter) => void;
}

/** Buttons for the pinned filters. The one that is in force is marked. */
export function PinnedFilters({ value, onApply }: SavedFiltersProps) {
  const { data = [] } = useQuery(savedFiltersQuery);
  const pinned = data.filter((saved) => saved.pinned);
  if (pinned.length === 0) return null;
  return (
    <nav aria-label="Pinned filters" className="flex flex-wrap gap-2">
      {pinned.map(({ id, name, filter }) => {
        const isInForce = filter !== null && keyOf(filter) === keyOf(value);
        return (
          <Button
            key={id}
            size="sm"
            variant={isInForce ? 'secondary' : 'outline'}
            aria-current={isInForce || undefined}
            className="max-w-60 pointer-coarse:h-10"
            onClick={() => (filter ? onApply(filter) : toast.error(`${name}: ${unreadable}`))}
          >
            <Pin aria-hidden />
            <span className="truncate">{name}</span>
          </Button>
        );
      })}
    </nav>
  );
}

/** The menu of saved filters, with ways to save the one in force and to change the others. */
export function SavedFilters({ value, onApply }: SavedFiltersProps) {
  const { data = [], isError } = useQuery(savedFiltersQuery);
  const [isNaming, setIsNaming] = useState(false);
  const [isManaging, setIsManaging] = useState(false);
  const isEmpty = Object.keys(paramsOf(value)).length === 0;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="outline" />}>
          <Bookmark aria-hidden /> Saved <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-72 max-w-[calc(100vw-1.5rem)] pointer-coarse:[&_[role=menuitem]]:min-h-10"
        >
          {data.map(({ id, name, pinned, filter }) => (
            <DropdownMenuItem key={id} disabled={!filter} onClick={() => filter && onApply(filter)}>
              <span className="min-w-0 truncate">{name}</span>
              {!filter && <span className="text-xs">Cannot be read</span>}
              {pinned && <Pin aria-label="Pinned" className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          {data.length === 0 && (
            <p className="px-2 py-1.5 text-muted-foreground">
              {isError ? 'The saved filters could not load' : 'Nothing saved yet'}
            </p>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={isEmpty} onClick={() => setIsNaming(true)}>
            Save this filter…
          </DropdownMenuItem>
          <DropdownMenuItem disabled={data.length === 0} onClick={() => setIsManaging(true)}>
            Manage saved filters…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <NameDialog open={isNaming} onOpenChange={setIsNaming} filter={value} />
      <ManageDialog
        open={isManaging}
        onOpenChange={setIsManaging}
        list={data}
        current={isEmpty ? null : value}
      />
    </>
  );
}

const formSchema = z.object({ name: recordName, pinned: z.boolean() });

interface NameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The one to rename. Without it, `filter` is saved as a new one. */
  saved?: SavedFilter;
  filter: RegisterFilter | null;
  finalFocus?: () => HTMLElement | null;
}

function NameDialog({ open, onOpenChange, ...form }: NameDialogProps) {
  // The form is made anew each time it opens, and stays while the dialog fades out.
  const [[wasOpen, key], setShown] = useState([open, 0]);
  if (open !== wasOpen) setShown([open, open ? key + 1 : key]);
  return <NameForm key={key} open={open} onOpenChange={onOpenChange} {...form} />;
}

function NameForm({ saved, filter, ...dialog }: NameDialogProps) {
  const { register, handleSubmit, formState, watch, setValue } = useForm({
    defaultValues: { name: saved?.name ?? '', pinned: saved?.pinned ?? false },
    resolver: zodResolver(formSchema),
  });
  const { names } = useSearchNames();
  const change = useSavedChange();
  const isTaken = change.error instanceof ApiError && change.error.code === 'name_taken';
  const submit = handleSubmit((values) =>
    change.mutate(
      () =>
        saved
          ? send(api.transactions.saved[':id'].$patch({ param: { id: saved.id }, json: values }))
          : send(api.transactions.saved.$post({ json: { ...values, filter: filter ?? {} } })),
      {
        onSuccess: () => {
          toast.success(`${values.name} is saved`);
          dialog.onOpenChange(false);
        },
      },
    ),
  );
  return (
    <FormDialog
      {...dialog}
      title={saved ? 'Rename the filter' : 'Save this filter'}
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
      {filter && (
        <p className="text-muted-foreground">
          Finds <FilterText filter={filter} names={names} />
        </p>
      )}
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the control */}
      <label className="flex items-center gap-2">
        <Checkbox
          checked={watch('pinned')}
          onCheckedChange={(isOn) => setValue('pinned', isOn, { shouldDirty: true })}
        />
        Pin it above the list
      </label>
    </FormDialog>
  );
}

/** What a filter finds, as it is typed in the search box. The view is not something to type. */
function FilterText({ filter, names }: { filter: RegisterFilter; names: SearchNames }) {
  const { view, ...rest } = filter;
  const search = printSearch(rest, names);
  return (
    <span className="text-xs break-words text-foreground">
      {view && `To review${search && ', '}`}
      {search && <code>{search}</code>}
    </span>
  );
}

interface ManageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list: SavedFilter[];
  /** The filter of the page, unless it is empty. */
  current: RegisterFilter | null;
}

function ManageDialog({ open, onOpenChange, list, current }: ManageDialogProps) {
  const [asked, setAsked] = useState<{ what: 'rename' | 'delete'; saved: SavedFilter }>();
  const [isAsking, setIsAsking] = useState(false);
  const rows = useRef<HTMLUListElement>(null);
  // The menu that opened a dialog is gone by the time it closes, and a deleted row is as well.
  const finalFocus = () =>
    document.getElementById(`saved-filter-${asked?.saved.id}`) ?? rows.current;
  const { names } = useSearchNames();
  const change = useSavedChange();
  const onError = ({ message }: Error) => void toast.error(message);
  const ask = (what: 'rename' | 'delete', saved: SavedFilter) => {
    setAsked({ what, saved });
    setIsAsking(true);
  };
  const update = ({ id }: SavedFilter, json: SavedFilterUpdate, done: string) =>
    change.mutate(() => send(api.transactions.saved[':id'].$patch({ param: { id }, json })), {
      onSuccess: () => toast.success(done),
      onError,
    });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg">
        <DialogTitle>Saved filters</DialogTitle>
        <DialogDescription>
          Dates such as this month move along with today. The pinned ones are above the list.
        </DialogDescription>
        {list.length === 0 && <p className="text-muted-foreground">There are none left.</p>}
        <ul
          ref={rows}
          tabIndex={-1}
          aria-label="Saved filters"
          className="-mx-1 min-h-0 divide-y overflow-y-auto px-1 outline-none"
        >
          {list.map((saved) => (
            <li key={saved.id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 font-medium">
                  <span className="truncate">{saved.name}</span>
                  {saved.pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0" />}
                </p>
                {saved.filter ? (
                  <FilterText filter={saved.filter} names={names} />
                ) : (
                  <p className="text-xs text-destructive">{unreadable}</p>
                )}
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger
                  id={`saved-filter-${saved.id}`}
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="max-md:size-11"
                      aria-label={`Actions for ${saved.name}`}
                    />
                  }
                >
                  <Ellipsis aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-60 max-md:[&_[role=menuitem]]:min-h-10"
                >
                  <DropdownMenuItem
                    disabled={change.isPending}
                    onClick={() =>
                      update(
                        saved,
                        { pinned: !saved.pinned },
                        `${saved.name} is ${saved.pinned ? 'no longer ' : ''}pinned`,
                      )
                    }
                  >
                    {saved.pinned ? 'Unpin' : 'Pin'}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => ask('rename', saved)}>Rename…</DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!current || change.isPending}
                    onClick={() =>
                      current && update(saved, { filter: current }, `${saved.name} is replaced`)
                    }
                  >
                    Replace with the current filter
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => ask('delete', saved)}>
                    Delete…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
        <NameDialog
          open={isAsking && asked?.what === 'rename'}
          onOpenChange={setIsAsking}
          saved={asked?.saved}
          filter={asked?.saved.filter ?? null}
          finalFocus={finalFocus}
        />
        <ConfirmDialog
          open={isAsking && asked?.what === 'delete'}
          onOpenChange={setIsAsking}
          finalFocus={finalFocus}
          title={`Delete ${asked?.saved.name}?`}
          description="Only the saved filter goes. Your transactions stay as they are."
          confirmLabel="Delete filter"
          destructive
          pending={change.isPending}
          onConfirm={() =>
            asked &&
            change.mutate(
              () => send(api.transactions.saved[':id'].$delete({ param: { id: asked.saved.id } })),
              {
                onSuccess: () => {
                  toast.success(`${asked.saved.name} is deleted`);
                  setIsAsking(false);
                },
                onError,
              },
            )
          }
        />
      </DialogContent>
    </Dialog>
  );
}
