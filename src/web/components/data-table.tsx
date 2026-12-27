import {
  createExpandedRowModel,
  createSortedRowModel,
  type ExpandedState,
  type Row,
  rowExpandingFeature,
  rowSortingFeature,
  type SortFn,
  tableFeatures,
  useTable,
} from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { cn } from 'cn';
import { ArrowDown, ArrowUp, ChevronRight, Inbox } from 'lucide-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '@/web/components/ui/button';
import { Checkbox } from '@/web/components/ui/checkbox';
import { focusInstead } from '@/web/lib/final-focus';
import {
  idRange,
  isSelected,
  loadedState,
  noRows,
  type RowSelection,
  setSelected,
} from '@/web/lib/row-selection';
import { useMediaQuery } from '@/web/lib/use-media-query';
import { useColumnChooser } from './column-chooser';
import { EmptyState, LoadingState } from './states';

export interface DataColumn<T> {
  id: string;
  /** Plain text: the column heading and its name in the column chooser. */
  header: string;
  /** What the column sorts by, and what it shows when there is no `cell`. Blanks sort last. */
  value?: (row: T) => string | number | null | undefined;
  cell?: (row: T) => ReactNode;
  align?: 'start' | 'center' | 'end';
  /** Aligns figures at the end and sorts the largest first. */
  numeric?: boolean;
  /** Sorts downwards on the first click, for example for dates. */
  sortDescFirst?: boolean;
  sortable?: boolean;
  /** Width in pixels. Columns without one share the space that is left. */
  width?: number;
  /** `false` keeps the column out of the column chooser and always visible. */
  hideable?: boolean;
  defaultHidden?: boolean;
  /** A total at the foot of the column. */
  footer?: ReactNode;
}

export interface SortState {
  id: string;
  desc: boolean;
}

export interface TableSection {
  key: string;
  label: ReactNode;
  /** Keeps the section above the others whatever the sort, for example "Pending". */
  pinned?: boolean;
}

export interface DataTableHandle {
  /**
   * Makes a row the active one and scrolls to it, with `room` pixels free below it. The caller decides
   * what gets the focus.
   */
  showRow: (id: string, room?: number) => void;
}

export interface DataTableProps<T extends object> {
  ref?: Ref<DataTableHandle>;
  /** Accessible name of the table. */
  label: string;
  rows: readonly T[];
  /** Names what the rows were asked for by. When it changes, the table goes back to its top. */
  queryKey?: string;
  /** Keep this array, `rows` and `getSection` stable between renders, or every render sorts again. */
  columns: readonly DataColumn<T>[];
  getRowId: (row: T) => string;
  /** Names a row for its checkbox and its expand button. */
  getRowLabel: (row: T) => string;

  /** Controlled sort. Leave out and use `defaultSort` to let the table hold it. */
  sort?: SortState | null;
  defaultSort?: SortState;
  onSortChange?: (sort: SortState) => void;
  /** The rows already arrive sorted, for example by the server. */
  manualSort?: boolean;

  selection?: {
    value: RowSelection;
    onChange: (selection: RowSelection) => void;
    /**
     * Rows the query finds in all. When more than are loaded, the table offers to select them; when
     * all are loaded, the header box does so at once.
     */
    matchingCount?: number;
    /** Buttons that act on the selection, shown beside its count. */
    actions?: ReactNode;
  };

  /** Return null when headings make no sense, for example month headings when sorted by amount. */
  getSection?: (row: T, sort: SortState | null) => TableSection | null;
  getSubRows?: (row: T) => readonly T[] | undefined;
  /**
   * For sub-rows that are records like the others, which are only under them, and not parts of one.
   * The caller holds the ids of those that are open. Without `onToggle` they stay as they are.
   */
  tree?: { open: ReadonlySet<string>; onToggle?: (id: string) => void };
  /** Runs on a click on the row, or Enter. */
  onRowActivate?: (row: T) => void;
  /**
   * Says what the keys of its cells do. A control with `aria-keyshortcuts="T"` is pressed by T while
   * its row is the active one; such controls need `tabIndex={-1}`, as the table is one Tab stop.
   */
  keyHelp?: string;
  /** The same for the cards on a narrow screen, which may have other controls. */
  cardKeyHelp?: string;

  /** Whether more rows can be loaded. Leave out when all of them are here. */
  more?: 'idle' | 'loading' | 'error';
  onEndReached?: () => void;

  /**
   * The rows are still those of the query before, and nothing can be done with them. The headings stay
   * in use, and so does what is in `toolbar`.
   */
  stale?: boolean;
  /** The first load. Keep showing the old rows while they are only being refreshed. */
  loading?: boolean;
  /** Replaces the table, for example with an `ErrorState`. */
  error?: ReactNode;
  empty?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;

  /** Shows the column chooser and stores the choice under this key. */
  columnsKey?: string;
  density?: 'compact' | 'normal' | 'comfortable';
  /** Draws each row as a card below 640 px. */
  renderCard?: (row: T) => ReactNode;
  /** Sets the height of the scrolling area. */
  className?: string;
}

const features = tableFeatures({
  rowSortingFeature,
  rowExpandingFeature,
  sortedRowModel: createSortedRowModel(),
  expandedRowModel: createExpandedRowModel(),
});

type TableRow<T extends object> = Row<typeof features, T>;
type Item<T extends object> =
  | { kind: 'section'; key: string; section: TableSection }
  | { kind: 'row'; key: string; row: TableRow<T> };

const rowHeights = { compact: 32, normal: 40, comfortable: 52 };
const HEADER_HEIGHT = 36;
/** Two lines of text. Cards of another height are measured once drawn. */
const CARD_HEIGHT = 57;
const PAGE_STEP = 10;
const FOOTER_HEIGHT = 36;
const INDENT = 16;

const collator = new Intl.Collator(undefined, { numeric: true });

function compareValues<T extends object>(a: TableRow<T>, b: TableRow<T>, id: string): number {
  const [x, y] = [a.getValue(id), b.getValue(id)];
  return typeof x === 'number' && typeof y === 'number'
    ? x - y
    : collator.compare(String(x), String(y));
}

const everyMatch: RowSelection = { kind: 'matching', except: new Set() };

/** Puts rows under their section's heading, in the order the sections first appear. */
function toItems<T extends object>(
  rows: readonly TableRow<T>[],
  sectionOf: (row: T) => TableSection | null | undefined,
): Item<T>[] {
  const groups = new Map<string | null, { section?: TableSection; items: Item<T>[] }>();
  let current: Item<T>[] = [];
  for (const row of rows) {
    if (row.depth === 0) {
      const section = sectionOf(row.original) ?? undefined;
      const key = section?.key ?? null;
      const group = groups.get(key) ?? { section, items: [] };
      groups.set(key, group);
      current = group.items;
    }
    current.push({ kind: 'row', key: row.id, row });
  }
  return [...groups.values()]
    .sort((a, b) => Number(b.section?.pinned ?? false) - Number(a.section?.pinned ?? false))
    .flatMap(({ section, items }) =>
      section ? [{ kind: 'section', key: `section:${section.key}`, section }, ...items] : items,
    );
}

/** The rows among the items, and the place of each among the rows. */
function toPlaces<T extends object>(items: readonly Item<T>[]) {
  const rowItems: { key: string; row: TableRow<T>; index: number }[] = [];
  const positions = new Map<string, number>();
  const selectableIds: string[] = [];
  for (const [index, item] of items.entries()) {
    if (item.kind !== 'row') continue;
    positions.set(item.key, rowItems.length);
    rowItems.push({ key: item.key, row: item.row, index });
    // Parts of a row belong to it and are never selected on their own.
    if (item.row.depth === 0) selectableIds.push(item.key);
  }
  return { rowItems, positions, selectableIds };
}

const controls = [
  'a, button, input, label, select, textarea',
  ...['button', 'checkbox', 'combobox', 'radio', 'switch'].map((role) => `[role="${role}"]`),
].join();

/** Clicks on a control in a row, or in a popup opened from it, are not clicks on the row. */
function isRowClick(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as Element;
  return event.currentTarget.contains(target) && !target.closest(controls);
}

/**
 * Whether the page has scrolled an element away. The bar at the top covers its scroll margin, and the
 * bars below the table cover `below`.
 */
function isOutsideWindow(element: HTMLElement | null, below: number): boolean {
  if (!element) return true;
  const { top, bottom, height } = element.getBoundingClientRect();
  const above = Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
  return height > 0 && (bottom <= above || top >= window.innerHeight - below);
}

/**
 * The table for every list of records. It draws only the rows in view and scrolls inside its own
 * frame. The table is one Tab stop: arrow keys move the active row, Space selects, Enter opens.
 */
export function DataTable<T extends object>({
  ref,
  label,
  rows,
  queryKey,
  columns,
  getRowId,
  getRowLabel,
  sort: controlledSort,
  defaultSort,
  onSortChange,
  manualSort = false,
  selection,
  getSection,
  getSubRows,
  tree,
  onRowActivate,
  keyHelp,
  cardKeyHelp,
  more,
  onEndReached,
  stale = false,
  loading = false,
  error,
  empty,
  toolbar,
  footer,
  columnsKey,
  density = 'normal',
  renderCard,
  className = 'max-h-[70dvh]',
}: DataTableProps<T>) {
  const gridId = useId();
  const gridRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const rangeStart = useRef<string | null>(null);
  const notDrawnYet = useRef<{ id: string; room: number } | null>(null);
  const [ownSort, setOwnSort] = useState<SortState | null>(defaultSort ?? null);
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [activeId, setActiveId] = useState<string | null>(null);
  const isNarrow = useMediaQuery('(width < 40rem)');
  const { visible, chooser } = useColumnChooser(columns, columnsKey);

  const { id: sortId, desc: sortDesc = false } =
    (controlledSort === undefined ? ownSort : controlledSort) ?? {};
  // The same object while it says the same, or every render of the page would sort again.
  const sort = useMemo(
    () => (sortId === undefined ? null : { id: sortId, desc: sortDesc }),
    [sortId, sortDesc],
  );
  const asCards = isNarrow && renderCard !== undefined;
  const hasTotals = !asCards && visible.some((column) => column.footer !== undefined);

  const columnDefs = useMemo(
    () =>
      columns.map(({ id, value }) => ({
        id,
        accessorFn: (row: T) => value?.(row) ?? undefined,
        sortUndefined: 'last' as const,
        sortFn: compareValues as SortFn<typeof features, T>,
      })),
    [columns],
  );
  // Rows remember what they were sorted by, so new columns need rows without that memory.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const data = useMemo(() => [...rows], [rows, columns]);
  const sorting = useMemo(() => (sort ? [sort] : []), [sort]);
  const openInTree = tree?.open;
  const expandedInTree = useMemo(
    () => openInTree && Object.fromEntries([...openInTree].map((id) => [id, true])),
    [openInTree],
  );
  const table = useTable({
    features,
    data,
    columns: columnDefs,
    getRowId,
    getSubRows,
    state: { sorting, expanded: expandedInTree ?? expanded },
    enableExpanding: !tree || tree.onToggle !== undefined,
    onExpandedChange: setExpanded,
    // Rows stay open when another batch arrives or the list refreshes.
    autoResetExpanded: false,
    manualSorting: manualSort,
  });

  const tableRows = table.getRowModel().rows;
  const items = useMemo(
    () => toItems(tableRows, (row) => getSection?.(row, sort)),
    [tableRows, getSection, sort],
  );
  // The list can have thousands of rows, and this is drawn again for each scroll and each key.
  const { rowItems, positions, selectableIds } = useMemo(() => toPlaces(items), [items]);
  const positionOf = (id: string | null) => (id === null ? -1 : (positions.get(id) ?? -1));

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      if (items[index]?.kind === 'section') return rowHeights.compact;
      return asCards ? CARD_HEIGHT : rowHeights[density];
    },
    getItemKey: useCallback((index: number) => items[index]?.key ?? index, [items]),
    overscan: 8,
    // The sticky header covers this much of the frame.
    scrollPaddingEnd: HEADER_HEIGHT * 2,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: rows must be measured again when their height changes
  useEffect(() => virtualizer.measure(), [virtualizer, density, asCards]);
  const virtualItems = virtualizer.getVirtualItems();

  // biome-ignore lint/correctness/useExhaustiveDependencies: the place in one list means nothing in another
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    setActiveId(null);
  }, [queryKey]);

  const lastDrawn = virtualItems.at(-1);
  const nearEnd = lastDrawn !== undefined && lastDrawn.index >= items.length - PAGE_STEP;
  const loadMore = useEffectEvent(() => onEndReached?.());
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new batch may still end in view
  useEffect(() => {
    if (nearEnd && more === 'idle') loadMore();
  }, [nearEnd, more, rows.length]);

  function toggleSort({ id, numeric = false, sortDescFirst = numeric }: DataColumn<T>) {
    const next = { id, desc: sort?.id === id ? !sort.desc : sortDescFirst };
    setOwnSort(next);
    onSortChange?.(next);
  }

  // The caller can clear the selection too, for example after an action on it.
  const nothingSelected = selection?.value.kind === 'rows' && selection.value.ids.size === 0;
  const isEmpty = rows.length === 0 && !loading && !error;
  const emptyRef = useRef<HTMLDivElement>(null);
  const hadBar = useRef(false);
  useEffect(() => {
    if (!nothingSelected && !isEmpty) {
      hadBar.current = true;
      return;
    }
    rangeStart.current = null;
    // The bar took the button that was pressed along, and the focus with it.
    if (hadBar.current && document.activeElement === document.body) {
      const instead = emptyRef.current?.querySelector<HTMLElement>('a[href], button');
      focusInstead(gridRef.current ?? instead ?? emptyRef.current, { preventScroll: true });
    }
    hadBar.current = false;
  }, [nothingSelected, isEmpty]);

  /** For the header box and the bar, which leave no single row to start a range from. */
  function replaceSelection(value: RowSelection) {
    rangeStart.current = null;
    selection?.onChange(value);
  }

  function toggleSelected(id: string, extend: boolean) {
    if (!selection) return;
    const { value } = selection;
    const ids = extend ? idRange(selectableIds, rangeStart.current, id) : [id];
    selection.onChange(setSelected(value, ids, !isSelected(value, id)));
    rangeStart.current = id;
  }

  function toggleOpen(row: TableRow<T>) {
    if (tree) tree.onToggle?.(row.id);
    else row.toggleExpanded();
  }

  const isActivating = useRef(false);
  /** Marks a row that was clicked, and puts the keyboard where the pointer is. */
  function activate(id: string) {
    setActiveId(id);
    isActivating.current = true;
    gridRef.current?.focus({ preventScroll: true });
    isActivating.current = false;
  }

  /** From the element itself, because the virtualizer hears of a scroll a moment later. */
  const scrollTop = () => scrollRef.current?.scrollTop ?? 0;

  /**
   * How much of the window the bars below the table cover, once they stick to its bottom. On a phone
   * only the one with the selection does, and the box around them has no size.
   */
  function coveredBelow() {
    const heightOf = (element?: Element | null) => element?.getBoundingClientRect().height ?? 0;
    const bars = barsRef.current;
    return heightOf(bars) || heightOf(bars?.querySelector('[data-bottom-bar]'));
  }

  /** Rows drawn beyond the edge of the frame do not count: nobody can see them. */
  function inView(id: string) {
    const top = scrollTop();
    const covered = HEADER_HEIGHT + (hasTotals ? FOOTER_HEIGHT : 0);
    const bottom = top + (scrollRef.current?.clientHeight ?? 0) - covered;
    const inFrame = virtualItems.some(
      ({ key, start, end }) => key === id && end > top && start < bottom,
    );
    return inFrame && !isOutsideWindow(rowElement(id), coveredBelow());
  }

  /** The first row in view. */
  function topRowId(): string | null {
    const top = scrollTop();
    const atTop = virtualizer.getVirtualItemForOffset(top);
    let from = atTop ? atTop.index + Number(atTop.start < top) : 0;
    while (items[from]?.kind === 'section') from += 1;
    return (items[from] ?? rowItems.at(-1))?.key ?? null;
  }

  /** Makes sure that the table has an active row, without moving what is on screen. */
  function ensureActive() {
    const first = topRowId();
    // A click sets the active row just before it moves the focus here.
    setActiveId((current) => (positionOf(current) === -1 ? first : current));
  }

  const rowElement = (id: string) => document.getElementById(`${gridId}${id}`);

  /** Scrolls the page to a row, which a frame without a height of its own leaves to it. */
  function showInWindow(id: string, room = 0) {
    const element = rowElement(id);
    if (element) {
      // The bars grow with a selection and when they wrap, so no fixed margin keeps the row clear.
      element.style.scrollMarginBottom = `${coveredBelow() + room}px`;
      element.scrollIntoView({ block: 'nearest' });
    }
    // A row further away is drawn once the frame has scrolled.
    notDrawnYet.current = element ? null : { id, room };
  }
  useLayoutEffect(() => {
    const { id, room } = notDrawnYet.current ?? {};
    if (id !== undefined && rowElement(id)) showInWindow(id, room);
  });

  function moveTo(position: number, room?: number) {
    const target = rowItems[Math.min(Math.max(position, 0), rowItems.length - 1)];
    if (!target) return;
    setActiveId(target.key);
    virtualizer.scrollToIndex(target.index);
    showInWindow(target.key, room);
  }

  useImperativeHandle(ref, () => ({
    showRow(id, room) {
      const position = positionOf(id);
      if (position !== -1) moveTo(position, room);
    },
  }));

  /** The control in a row that says it answers to this key. */
  const controlFor = (id: string, key: string) =>
    [
      ...(document
        .getElementById(`${gridId}${id}`)
        ?.querySelectorAll<HTMLElement>('[aria-keyshortcuts]') ?? []),
    ].find((element) => element.getAttribute('aria-keyshortcuts') === key.toUpperCase());

  function handleKeyDown(event: KeyboardEvent<HTMLTableElement>) {
    // Keys pressed in a control inside a cell belong to that control.
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const position = positionOf(activeId);
    const row = rowItems[position]?.row;
    const moves: Record<string, number> = {
      ArrowDown: position + 1,
      ArrowUp: position - 1,
      PageDown: position + PAGE_STEP,
      PageUp: position - PAGE_STEP,
      Home: 0,
      End: rowItems.length - 1,
    };
    const destination = moves[event.key];
    const acts = [' ', 'Enter', 'ArrowLeft', 'ArrowRight'].includes(event.key);
    const control = activeId === null ? undefined : controlFor(activeId, event.key);
    if (destination === undefined && !acts && !control) return;
    // Still kept from the page, which would scroll.
    if (stale) return event.preventDefault();
    // The active row has left the list, so start again from the rows in view.
    if (!row && event.key !== 'Home' && event.key !== 'End') {
      const first = topRowId();
      setActiveId(first);
      if (first) showInWindow(first);
    } else if (destination !== undefined) moveTo(destination);
    else if (!row) return;
    // Show the row first, so that nobody changes one they cannot see.
    else if (!inView(row.id)) moveTo(position);
    else if (control) control.click();
    else if (event.key === ' ') {
      if (row.depth === 0) toggleSelected(row.id, event.shiftKey);
    } else if (event.key === 'Enter') onRowActivate?.(row.original);
    else if (event.key === 'ArrowRight' && row.getCanExpand()) {
      if (!row.getIsExpanded()) toggleOpen(row);
    } else if (event.key === 'ArrowLeft' && row.getCanExpand() && row.getIsExpanded()) {
      toggleOpen(row);
    } else if (event.key === 'ArrowLeft' && row.parentId) {
      moveTo(positionOf(row.parentId));
    } else return;
    event.preventDefault();
  }

  const toolbarRow = (toolbar || (chooser && !asCards)) && (
    // At the top, as a search can have a message below it.
    <div className="flex flex-wrap items-start gap-2">
      {toolbar}
      {!asCards && <div className="ml-auto">{chooser}</div>}
    </div>
  );
  const replacement =
    error ||
    (loading && <LoadingState label={`Loading ${label.toLowerCase()}`} />) ||
    (isEmpty && (
      <div ref={emptyRef} tabIndex={-1} className="outline-none">
        {empty ?? (
          <EmptyState
            icon={Inbox}
            title="Nothing to show"
            description="No records match this view."
          />
        )}
      </div>
    ));
  if (replacement) {
    return (
      <div className="space-y-3">
        {toolbarRow}
        {replacement}
      </div>
    );
  }

  const columnCount =
    (asCards ? 1 : visible.length) + Number(Boolean(selection)) + Number(Boolean(getSubRows));
  const help = [
    'Arrow keys move between the rows.',
    selection && 'Space selects a row.',
    onRowActivate && 'Enter opens it.',
    asCards ? cardKeyHelp : keyHelp,
  ];
  /** A card is as high as what is in it. */
  const rowHeight = asCards ? undefined : rowHeights[density];
  const minWidth = visible.reduce((sum, { width = 140 }) => sum + width, 0);

  return (
    <div className="space-y-3">
      {toolbarRow}
      <p id={`${gridId}help`} className="sr-only">
        {help.filter(Boolean).join(' ')}
      </p>
      {/* Clipped, not hidden: then the bar with the selection can stick to the screen. */}
      <div className="overflow-clip rounded-xl border bg-card">
        <div ref={scrollRef} className={cn('relative overflow-auto overscroll-contain', className)}>
          {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: both of its roles support these */}
          <table
            ref={gridRef}
            tabIndex={0}
            role={getSubRows ? 'treegrid' : 'grid'}
            aria-label={label}
            aria-describedby={`${gridId}help`}
            // -1 stands for a number that is not known yet.
            aria-rowcount={more ? -1 : items.length + 1}
            aria-multiselectable={selection ? true : undefined}
            aria-activedescendant={
              virtualItems.some(({ key }) => key === activeId) ? `${gridId}${activeId}` : undefined
            }
            className="group/grid w-full table-fixed border-separate border-spacing-0 outline-none"
            style={{ minWidth: asCards ? undefined : minWidth }}
            onKeyDown={handleKeyDown}
            onFocus={(event) => {
              if (event.target === event.currentTarget) {
                ensureActive();
                // The row that was clicked is not the active one here yet.
                if (isActivating.current) return;
                // Whoever comes back with Tab goes on from the same row, so it should be in sight.
                const isByTab = event.relatedTarget && event.target.matches(':focus-visible');
                const position = positionOf(activeId);
                if (isByTab && activeId && position !== -1 && !inView(activeId)) moveTo(position);
                return;
              }
              // A popup that a cell opened can have a table, with rows of its own.
              if (!event.currentTarget.contains(event.target)) return;
              // From a control in a row, the arrow keys go on from that row.
              const row = event.target.closest<HTMLElement>('[data-row]');
              if (row?.dataset.row) setActiveId(row.dataset.row);
            }}
          >
            <colgroup>
              {selection && <col style={{ width: 40 }} />}
              {getSubRows && <col style={{ width: 32 }} />}
              {asCards ? (
                <col />
              ) : (
                visible.map(({ id, width }) => <col key={id} style={{ width }} />)
              )}
            </colgroup>
            <thead className={cn(asCards && !selection && 'sr-only')}>
              <tr aria-rowindex={1}>
                {selection && (
                  <HeaderCell className="pl-3" inert={stale}>
                    <SelectAll
                      selection={selection.value}
                      loadedIds={selectableIds}
                      total={selection.matchingCount}
                      onChange={replaceSelection}
                    />
                  </HeaderCell>
                )}
                {getSubRows && <HeaderCell label={tree ? 'Under it' : 'Parts'} />}
                {asCards ? (
                  <HeaderCell className="px-2 text-left font-medium">{label}</HeaderCell>
                ) : (
                  visible.map((column) => (
                    <HeaderCell
                      key={column.id}
                      className={cn('px-2.5 font-medium', alignment(column))}
                      sorted={sort?.id === column.id ? sort : undefined}
                    >
                      {column.value && column.sortable !== false ? (
                        <SortButton
                          column={column}
                          sorted={sort?.id === column.id ? sort : undefined}
                          onClick={() => toggleSort(column)}
                        />
                      ) : (
                        column.header
                      )}
                    </HeaderCell>
                  ))
                )}
              </tr>
            </thead>
            {/* New rows for each layout: only cards carry the index that measuring them needs. */}
            <tbody key={asCards ? 'cards' : 'rows'} inert={stale}>
              <Spacer height={virtualItems[0]?.start ?? 0} />
              {virtualItems.map(({ index }) => {
                const item = items[index];
                if (!item) return null;
                const measure = { 'data-index': index, ref: virtualizer.measureElement };
                if (item.kind === 'section') {
                  return (
                    <tr key={item.key} {...(asCards && measure)} aria-rowindex={index + 2}>
                      <td
                        colSpan={columnCount}
                        className="border-b bg-muted/60 px-3 text-xs font-semibold text-muted-foreground"
                        style={{ height: rowHeights.compact }}
                      >
                        {item.section.label}
                      </td>
                    </tr>
                  );
                }
                const { row } = item;
                const selected = selection !== undefined && isSelected(selection.value, row.id);
                const name = getRowLabel(row.original);
                return (
                  <tr
                    key={row.id}
                    {...(asCards && measure)}
                    id={`${gridId}${row.id}`}
                    data-row={row.id}
                    data-active={row.id === activeId || undefined}
                    aria-rowindex={index + 2}
                    aria-level={getSubRows ? row.depth + 1 : undefined}
                    aria-expanded={row.getCanExpand() ? row.getIsExpanded() : undefined}
                    aria-selected={selection && row.depth === 0 ? selected : undefined}
                    className={cn(
                      // Clear of the top bar, which stays in place on narrow screens.
                      'group/row max-md:scroll-mt-[calc(3.5rem+var(--safe-top))] hover:bg-muted/50 aria-selected:bg-accent/60',
                      row.depth > 0 && !tree && 'bg-muted/30 text-muted-foreground',
                      onRowActivate && 'cursor-pointer',
                    )}
                    onMouseDown={(event) => {
                      // Shift extends the selection of rows here, not of text.
                      const inField = (event.target as Element).closest('input, textarea');
                      if (selection && event.shiftKey && !inField) event.preventDefault();
                    }}
                    onClick={(event) => {
                      if (!isRowClick(event)) return;
                      activate(row.id);
                      onRowActivate?.(row.original);
                    }}
                  >
                    {selection && (
                      <BodyCell height={rowHeight} className="pl-3">
                        {row.depth === 0 && (
                          <Checkbox
                            tabIndex={-1}
                            aria-label={`Select ${name}`}
                            checked={selected}
                            onClick={(event) => {
                              toggleSelected(row.id, event.shiftKey);
                              activate(row.id);
                            }}
                          />
                        )}
                      </BodyCell>
                    )}
                    {getSubRows && (
                      <BodyCell height={rowHeight}>
                        {row.getCanExpand() && (
                          <Button
                            variant="ghost"
                            size={tree ? 'icon-sm' : 'icon-xs'}
                            tabIndex={-1}
                            {...(tree
                              ? {
                                  'aria-label': `What is under ${name}`,
                                  'aria-expanded': row.getIsExpanded(),
                                }
                              : {
                                  'aria-label': `${row.getIsExpanded() ? 'Hide' : 'Show'} parts of ${name}`,
                                })}
                            onClick={() => {
                              toggleOpen(row);
                              activate(row.id);
                            }}
                          >
                            <ChevronRight
                              className={cn(
                                'transition-transform',
                                row.getIsExpanded() && 'rotate-90',
                              )}
                            />
                          </Button>
                        )}
                      </BodyCell>
                    )}
                    {asCards ? (
                      <BodyCell className="py-2.5 pr-2" indent={8 + row.depth * INDENT}>
                        {renderCard(row.original)}
                      </BodyCell>
                    ) : (
                      visible.map((column, position) => (
                        <BodyCell
                          key={column.id}
                          height={rowHeight}
                          indent={position === 0 ? 10 + row.depth * INDENT : undefined}
                          className={cn('truncate px-2.5', alignment(column))}
                        >
                          {column.cell ? column.cell(row.original) : column.value?.(row.original)}
                        </BodyCell>
                      ))
                    )}
                  </tr>
                );
              })}
              <Spacer height={virtualizer.getTotalSize() - (lastDrawn?.end ?? 0)} />
              {(more === 'loading' || more === 'error') && (
                <tr>
                  <td colSpan={columnCount} className="h-12 px-3 text-muted-foreground">
                    {more === 'loading' ? (
                      <span role="status">Loading more rows…</span>
                    ) : (
                      <span role="alert" className="flex items-center gap-3">
                        More rows could not load.
                        <Button variant="outline" size="sm" onClick={onEndReached}>
                          Try again
                        </Button>
                      </span>
                    )}
                  </td>
                </tr>
              )}
            </tbody>
            {hasTotals && (
              <tfoot>
                <tr>
                  {selection && <FooterCell />}
                  {getSubRows && <FooterCell />}
                  {visible.map((column) => (
                    <FooterCell key={column.id} className={alignment(column)}>
                      {column.footer}
                    </FooterCell>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        {/* In a low window both stay in view. A phone has no room for that: there only the bar does. */}
        <div ref={barsRef} className="z-10 max-sm:contents sm:sticky sm:bottom-0">
          {selection && (
            <SelectionBar
              {...selection}
              onChange={replaceSelection}
              loadedIds={selectableIds}
              total={selection.matchingCount}
              hasMore={more !== undefined}
            />
          )}
          {footer && <div className="border-t bg-card px-3 py-2.5">{footer}</div>}
        </div>
      </div>
    </div>
  );
}

function alignment({ align, numeric }: Pick<DataColumn<never>, 'align' | 'numeric'>) {
  const side = align ?? (numeric ? 'end' : 'start');
  return cn(
    { start: 'text-left', center: 'text-center', end: 'text-right' }[side],
    numeric && 'tabular-nums',
  );
}

/** No control makes a row higher than it is counted with, or reaches into the next: see `tap-high`. */
const tapHeight = (rowHeight: number) =>
  ({ '--tap': `${Math.min(rowHeight - 1, 40)}px` }) as CSSProperties;

function HeaderCell({
  label,
  sorted,
  inert,
  className,
  children,
}: {
  label?: string;
  sorted?: SortState;
  inert?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <th
      scope="col"
      inert={inert}
      aria-label={label}
      aria-sort={sorted && (sorted.desc ? 'descending' : 'ascending')}
      className={cn(
        'sticky top-0 z-10 truncate border-b bg-card text-xs text-muted-foreground',
        className,
      )}
      style={{ height: HEADER_HEIGHT, ...tapHeight(HEADER_HEIGHT) }}
    >
      {children}
    </th>
  );
}

function SortButton<T>({
  column,
  sorted,
  onClick,
}: {
  column: DataColumn<T>;
  sorted?: SortState;
  onClick: () => void;
}) {
  const Arrow = sorted?.desc ? ArrowDown : ArrowUp;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group/sort tap-text inline-flex max-w-full items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        // Keeps the heading flush with the figures below it.
        column.numeric && 'flex-row-reverse',
      )}
    >
      <span className="truncate">{column.header}</span>
      <Arrow
        aria-hidden
        className={cn('size-3 shrink-0', !sorted && 'opacity-0 group-hover/sort:opacity-50')}
      />
    </button>
  );
}

function BodyCell({
  height,
  indent,
  className,
  children,
}: {
  height?: number;
  indent?: number;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <td
      style={{ height, paddingLeft: indent, ...(height && tapHeight(height)) }}
      className={cn(
        'border-b border-border/60 group-focus-visible/grid:group-data-active/row:bg-ring/15 group-focus-visible/grid:group-data-active/row:first:shadow-[inset_3px_0_0_var(--ring)]',
        className,
      )}
    >
      {children}
    </td>
  );
}

function FooterCell({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <td
      className={cn(
        'sticky bottom-0 h-9 truncate border-t bg-card px-2.5 font-semibold',
        className,
      )}
    >
      {children}
    </td>
  );
}

/** Stands in for the rows above or below the ones drawn. */
function Spacer({ height }: { height: number }) {
  if (height <= 0) return null;
  return (
    <tr aria-hidden>
      <td style={{ height, padding: 0 }} />
    </tr>
  );
}

function SelectAll({
  selection,
  loadedIds,
  total,
  onChange,
}: {
  selection: RowSelection;
  loadedIds: readonly string[];
  total?: number;
  onChange: (selection: RowSelection) => void;
}) {
  const state = useMemo(() => loadedState(selection, loadedIds), [selection, loadedIds]);
  const isAllLoaded = total !== undefined && total <= loadedIds.length;
  return (
    <Checkbox
      aria-label="Select all loaded rows"
      checked={state === 'all'}
      indeterminate={state === 'some'}
      onCheckedChange={() => {
        if (state === 'all') onChange(noRows);
        else if (selection.kind === 'matching' || isAllLoaded) onChange(everyMatch);
        else onChange(setSelected(noRows, loadedIds, true));
      }}
    />
  );
}

/**
 * For a whole query it names the exceptions and does no sum, because an excepted row may have left
 * the query since.
 */
function describeSelection(value: RowSelection, loadedIds: readonly string[], total?: number) {
  if (value.kind === 'matching') {
    const except = value.except.size;
    if (except > 0) return `All matching rows selected, except ${except.toLocaleString()}`;
    if (total === 1) return 'The matching row is selected';
    return `All ${total === undefined ? '' : `${total.toLocaleString()} `}matching rows selected`;
  }
  const count = value.ids.size;
  const shown = count === 0 ? 0 : loadedIds.filter((id) => value.ids.has(id)).length;
  const missing = count - shown;
  const rows = `${count.toLocaleString()} ${count === 1 ? 'row' : 'rows'} selected`;
  return missing > 0 ? `${rows}, ${missing.toLocaleString()} not shown` : rows;
}

function SelectionBar({
  value,
  onChange,
  loadedIds,
  total,
  hasMore,
  actions,
}: {
  value: RowSelection;
  onChange: (selection: RowSelection) => void;
  loadedIds: readonly string[];
  total?: number;
  hasMore: boolean;
  actions?: ReactNode;
}) {
  const state = useMemo(() => loadedState(value, loadedIds), [value, loadedIds]);
  const description = useMemo(
    () => describeSelection(value, loadedIds, total),
    [value, loadedIds, total],
  );
  if (value.kind === 'rows' && value.ids.size === 0) return null;
  const offered = value.kind === 'rows' && state === 'all' && total !== undefined ? total : 0;
  const allLoaded = total === undefined ? !hasMore : total <= loadedIds.length;
  const noneLeft = allLoaded && !loadedIds.some((id) => isSelected(value, id));
  return (
    <div
      data-bottom-bar
      className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 border-t bg-secondary px-3 pt-2 pb-[max(0.5rem,var(--safe-bottom))] text-secondary-foreground"
    >
      <span role="status" className="font-medium">
        {description}
      </span>
      {offered > loadedIds.length && (
        <Button variant="outline" size="sm" onClick={() => onChange(everyMatch)}>
          Select all {offered.toLocaleString()} matching rows
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => onChange(noRows)}>
        Clear selection
      </Button>
      {actions && !(value.kind === 'matching' && noneLeft) && (
        <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </div>
  );
}
