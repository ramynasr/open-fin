import { type UseQueryOptions, useQuery } from '@tanstack/react-query';
import {
  Fragment,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Filter } from '@/shared/filters';
import { matchText } from '@/shared/names';
import type { Usage } from '@/shared/records';
import { type DataColumn, DataTable, type DataTableHandle } from '@/web/components/data-table';
import { ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/web/components/ui/dropdown-menu';
import { noRows, pruneSelection, type RowSelection } from '@/web/lib/row-selection';
import { type RecordFeature, type RecordFormProps, useDialogs } from './changes';
import {
  DeleteDialog,
  DeleteManyDialog,
  MergeDialog,
  nouns,
  type TargetPickerProps,
  type ToldOfMany,
} from './dialogs';
import { ListSearch, NoMatches } from './list-search';
import { isFocusFree, RowMenu, UsageLink } from './parts';

interface ListedRecord {
  id: string;
  name: string;
  usageCount: number;
  /** Whether anything has it, also without a transaction. Goes with `removeMany`. */
  isUsed?: boolean;
  /** How many transactions in the bin have it. */
  inBin?: number;
  defaultCategoryId?: string | null;
}

interface RecordListProps<T extends ListedRecord> {
  feature: Exclude<RecordFeature, 'categories'>;
  // biome-ignore lint/suspicious/noExplicitAny: the key only matters to the query itself
  query: UseQueryOptions<T[], Error, T[], any>;
  /** What the first column shows, for example the name with a dot of its colour. */
  nameCell: (record: T) => ReactNode;
  /** Columns between the name and the use. Keep the array stable. */
  columns: readonly DataColumn<T>[];
  /** A second line on a phone. */
  cardDetail?: (record: T) => ReactNode;
  filterFor: (id: string) => Filter;
  usage: (id: string) => Promise<Usage>;
  /** Gets the use that the owner was told of. */
  remove: (id: string, told: Usage) => Promise<unknown>;
  /**
   * Deletes records without transactions together, for lists that fill up by themselves. The owner was
   * told that something uses those of `usedIds`, and of so many in the bin: it has to refuse when that goes
   * for another by now.
   */
  removeMany?: (ids: string[], told: ToldOfMany) => Promise<unknown>;
  merge: (fromIds: string[], toId: string) => Promise<unknown>;
  /** Offers the records it is given true for. */
  picker: (props: TargetPickerProps, offers: (record: { id: string }) => boolean) => ReactNode;
  /** The dialog that edits a record. */
  form: (record: T, props: RecordFormProps) => ReactNode;
  mergeNote?: string;
  /** What a deletion means for what uses the record. */
  consequence: (usage: Usage) => ReactNode;
  empty: ReactNode;
}

type Shown<T> =
  | { name: 'edit'; record: T; fromMenu: boolean }
  | { name: 'delete'; record: T }
  | { name: 'merge'; records: T[] }
  | { name: 'deleteMany'; records: T[]; isUnused: boolean };

const keyHelp = 'T opens the transactions of a row, and M a menu of actions.';

/** A record that was saved, whose row can be elsewhere or gone once the list is loaded again. */
interface Landing {
  id: string;
  /** Whether the form was opened from the menu of the row, which gets the focus back. */
  fromMenu: boolean;
  /** The rows that were drawn after it, and then those before it from the nearest one up. */
  near: string[];
}

/** The settings page of tags and of payees: a list to search, sort, merge and edit. */
export function RecordList<T extends ListedRecord>(props: RecordListProps<T>) {
  const { feature, columns, nameCell, cardDetail, filterFor, picker, removeMany } = props;
  const { data, dataUpdatedAt, isPending, isError, refetch } = useQuery(props.query);
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState<RowSelection>(noRows);
  const { shown, key, open: openDialog, props: dialogProps } = useDialogs<Shown<T>>();
  const list = useRef<HTMLDivElement>(null);
  const table = useRef<DataTableHandle>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const landing = useRef<Landing | null>(null);
  const noun = nouns[feature];
  const label = feature === 'tags' ? 'Tags' : 'Payees';

  function open(dialog: Shown<T>) {
    // A list that is still on its way must not take the focus out of this dialog.
    landing.current = null;
    openDialog(dialog);
  }

  const wanted = matchText(search);
  const rows = useMemo(
    () => data?.filter(({ name }) => matchText(name).includes(wanted)) ?? [],
    [data, wanted],
  );

  const menu = (record: T) => (
    <RowMenu name={record.name} shortcut="M">
      <DropdownMenuItem
        onClick={() => {
          // Not every browser focuses a button that is clicked, and the table goes by the focus.
          table.current?.showRow(record.id);
          open({ name: 'edit', record, fromMenu: true });
        }}
      >
        Edit…
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => open({ name: 'merge', records: [record] })}>
        Merge into another…
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => open({ name: 'delete', record })}>
        Delete…
      </DropdownMenuItem>
    </RowMenu>
  );
  const usageOf = ({ id, name, usageCount }: T) => (
    <UsageLink name={name} count={usageCount} filter={filterFor(id)} shortcut="T" />
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cells only use what never changes
  const allColumns = useMemo<DataColumn<T>[]>(
    () => [
      { id: 'name', header: 'Name', value: ({ name }) => name, cell: nameCell, hideable: false },
      ...columns,
      {
        id: 'usage',
        header: 'Transactions',
        value: ({ usageCount }) => usageCount,
        cell: usageOf,
        numeric: true,
        width: 130,
      },
      { id: 'actions', header: 'Actions', cell: menu, align: 'end', width: 80, sortable: false },
    ],
    [columns],
  );

  /** These rows are about to go, and the one that had the focus would take it along. */
  function takeFocus(...ids: string[]) {
    // Without rows there is no grid either.
    const isLeft = rows.some(({ id }) => !ids.includes(id));
    const next = isLeft ? '[role=grid]' : 'input[type=search]';
    list.current?.querySelector<HTMLElement>(next)?.focus();
  }

  /** Follows a record to its new place, unless the owner has gone on to something else. */
  function land({ id, fromMenu, near }: Landing) {
    const grid = list.current?.querySelector<HTMLElement>('[role=grid]');
    const row = grid?.querySelector<HTMLElement>(`[data-row="${id}"]`);
    const { activeElement } = document;
    const activeId = grid?.querySelector<HTMLElement>('[data-active]')?.dataset.row ?? id;
    const isHere = row?.contains(activeElement) || (activeElement === grid && activeId === id);
    if (!isFocusFree() && !isHere) return;
    if (!grid) return takeFocus(id);
    const target = [id, ...near].find((other) => rows.some((record) => record.id === other));
    if (target) table.current?.showRow(target);
    const button = fromMenu && row?.querySelector<HTMLElement>('[aria-haspopup=menu]');
    (button || grid).focus({ preventScroll: true });
  }
  const handleRefreshed = useEffectEvent(() => {
    if (landing.current) land(landing.current);
    landing.current = null;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: also when a save changed nothing
  useEffect(() => handleRefreshed(), [dataUpdatedAt]);

  function handleSaved(id: string, fromMenu: boolean) {
    const drawn = [...(list.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
    const ids = drawn.map(({ dataset }) => dataset.row ?? '');
    const index = ids.indexOf(id);
    const near = [...ids.slice(index + 1), ...ids.slice(0, index + 1).reverse()];
    landing.current = { id, fromMenu, near };
  }

  /** Several that were merged or deleted. */
  function handleGone(ids: string[]) {
    setSelection(noRows);
    takeFocus(...ids);
  }

  // Of the rows in sight: a new name can take one out of what the search finds.
  const existing = pruneSelection(
    selection,
    rows.map(({ id }) => id),
  );
  const chosen = rows.filter(({ id }) => existing.kind === 'rows' && existing.ids.has(id));
  // Of the whole list, whatever is searched for.
  const unused = removeMany ? (data?.filter(({ isUsed }) => !isUsed) ?? []) : [];
  /** As the list is now, and as it was once the dialog fades out. */
  function toDelete({ records, isUnused }: { records: T[]; isUnused: boolean }) {
    if (!dialogProps.open) return records;
    if (isUnused) return unused;
    const ids = new Set(records.map(({ id }) => id));
    return data?.filter(({ id, usageCount }) => ids.has(id) && usageCount === 0) ?? [];
  }
  const merging = shown?.name === 'merge' ? shown.records : [];
  const mergingIds = merging.map(({ id }) => id);
  const isOne = merging.length === 1;

  return (
    <div ref={list}>
      <DataTable
        ref={table}
        label={label}
        rows={rows}
        columns={allColumns}
        getRowId={({ id }) => id}
        getRowLabel={({ name }) => name}
        defaultSort={{ id: 'name', desc: false }}
        keyHelp={keyHelp}
        cardKeyHelp={keyHelp}
        onRowActivate={(record) => open({ name: 'edit', record, fromMenu: false })}
        selection={{
          value: existing,
          onChange: setSelection,
          actions: (
            <>
              {removeMany && (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={chosen.length === 0 || chosen.some(({ usageCount }) => usageCount > 0)}
                  onClick={() => open({ name: 'deleteMany', records: chosen, isUnused: false })}
                >
                  Delete…
                </Button>
              )}
              <Button
                size="sm"
                disabled={chosen.length < 2}
                onClick={() => open({ name: 'merge', records: chosen })}
              >
                Merge into one…
              </Button>
            </>
          ),
        }}
        loading={isPending}
        error={
          isError &&
          !data && <ErrorState title={`Your ${feature} could not load`} onRetry={() => refetch()} />
        }
        empty={
          data?.length ? (
            <NoMatches
              noun={noun}
              search={search}
              onClear={() => setSearch('')}
              field={searchField}
            />
          ) : (
            props.empty
          )
        }
        toolbar={
          <>
            <ListSearch
              ref={searchField}
              what={feature}
              value={search}
              onChange={(text) => {
                setSearch(text);
                // Rows that are out of sight must not be merged along.
                setSelection(noRows);
              }}
            />
            {unused.length > 0 && (
              <Button
                variant="outline"
                onClick={() => open({ name: 'deleteMany', records: unused, isUnused: true })}
              >
                Delete unused {feature}…
              </Button>
            )}
          </>
        }
        renderCard={(record) => (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{nameCell(record)}</div>
              {cardDetail && (
                <div className="truncate text-xs text-muted-foreground">{cardDetail(record)}</div>
              )}
            </div>
            {usageOf(record)}
            {menu(record)}
          </div>
        )}
      />
      {shown?.name === 'edit' && (
        <Fragment key={key}>
          {props.form(shown.record, {
            ...dialogProps,
            onSaved: () => handleSaved(shown.record.id, shown.fromMenu),
            onMerged: () => handleGone([shown.record.id]),
          })}
        </Fragment>
      )}
      {shown?.name === 'merge' && (
        <MergeDialog
          key={key}
          {...dialogProps}
          feature={feature}
          names={merging.map(({ name }) => name)}
          note={props.mergeNote}
          picker={(target) => picker(target, ({ id }) => mergingIds.includes(id) !== isOne)}
          merge={(toId) =>
            props.merge(
              mergingIds.filter((id) => id !== toId),
              toId,
            )
          }
          onMerged={(toId) => handleGone(mergingIds.filter((id) => id !== toId))}
        />
      )}
      {shown?.name === 'deleteMany' && removeMany && (
        <DeleteManyDialog
          key={key}
          {...dialogProps}
          feature={feature}
          records={toDelete(shown)}
          isUnused={shown.isUnused}
          remove={removeMany}
          onRefused={refetch}
          onDeleted={handleGone}
        />
      )}
      {shown?.name === 'delete' && (
        <DeleteDialog
          key={key}
          {...dialogProps}
          feature={feature}
          record={shown.record}
          usage={() => props.usage(shown.record.id)}
          consequence={props.consequence}
          remove={(_, told) => props.remove(shown.record.id, told)}
          onDeleted={() => takeFocus(shown.record.id)}
        />
      )}
    </div>
  );
}
