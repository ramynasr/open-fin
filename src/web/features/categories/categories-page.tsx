import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ListTree, Lock, Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type CategoryItem, maxDepth, treeOf } from '@/shared/categories';
import { categoryKinds } from '@/shared/lists';
import { matchText } from '@/shared/names';
import { CategoryPicker } from '@/web/components/category-picker';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { type DataColumn, DataTable, type DataTableHandle } from '@/web/components/data-table';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/web/components/ui/dropdown-menu';
import { api, send } from '@/web/lib/api';
import { categoryIcon } from '@/web/lib/category-icons';
import { seriesColor } from '@/web/lib/chart-colors';
import { kindLabels } from '@/web/lib/kind-labels';
import { plural } from '@/web/lib/plural';
import { type DialogProps, useDialogs, useRecordChange } from '../records/changes';
import { comesBack, DeleteDialog, MergeDialog } from '../records/dialogs';
import { ListSearch, NoMatches, SearchNote } from '../records/list-search';
import { isFocusFree, RowAction, RowMenu, UsageLink } from '../records/parts';
import { categoriesQuery, useMerge } from './api';
import { type AddedCategory, CategoryForm, type CategoryTree, MoveDialog } from './category-form';

type Shown =
  | { name: 'add'; parentId: string | null }
  | { name: 'edit' | 'move' | 'hide' | 'merge' | 'delete'; category: CategoryItem };

const keyHelp =
  'The right arrow shows what is under a category, and the left arrow hides it. T opens its transactions, and M a menu of actions.';

/** Where the focus goes after a change, once the tree shows that change. */
interface Landing {
  focusId: string | null;
  isShown: (tree: CategoryTree) => boolean;
  /** The active row of the table when the change was made. */
  activeBefore: string | undefined;
}

const activeRow = () =>
  document.querySelector<HTMLElement>('[role=treegrid] [data-active]')?.dataset.row;

export function CategoriesPage() {
  const { data, isPending, isFetching, refetch } = useQuery(categoriesQuery);
  const tree = useMemo(() => treeOf(data ?? []), [data]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { shown, key, open, props } = useDialogs<Shown>();
  const [landing, setLanding] = useState<Landing | null>(null);
  const land = (next: Omit<Landing, 'activeBefore'>) =>
    setLanding({ ...next, activeBefore: activeRow() });
  const change = useRecordChange('categories');
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  const table = useRef<DataTableHandle>(null);
  const wanted = matchText(search);
  const found = useMemo(
    () => (data ?? []).filter(({ name }) => matchText(name).includes(wanted)),
    [data, wanted],
  );
  /** What a search leaves of the tree: the ones it found and all above them. Null without a search. */
  const inSearch = useMemo<ReadonlySet<string> | null>(() => {
    if (wanted === '') return null;
    const above = (id: string | null): string[] =>
      id === null ? [] : [id, ...above(tree.byId.get(id)?.parentId ?? null)];
    return new Set(found.flatMap(({ id }) => above(id)));
  }, [found, tree, wanted]);
  // `isPending` follows a moment after the key press, and a second press can come before that.
  const [isSending, setIsSending] = useState(false);
  const parents = (data ?? []).map(({ id }) => id).filter((id) => tree.children(id).length > 0);
  // `closed` also keeps those that are gone or have nothing under them any more.
  const isFolded = parents.some((id) => closed.has(id));

  /** The owner is elsewhere by now, so no row takes the focus any more. */
  function fold(ids: Iterable<string>) {
    setLanding(null);
    setClosed(new Set(ids));
  }

  function toggle(id: string) {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    fold(next);
  }

  function handleSearch(text: string) {
    setLanding(null);
    setSearch(text);
  }

  function handleChange(request: () => Promise<unknown>) {
    setIsSending(true);
    change.mutate(request, {
      onError: () => setLanding(null),
      onSettled: () => setIsSending(false),
    });
  }

  function handlePlace({ id, parentId }: CategoryItem, beforeId: string | null) {
    const positionIn = ({ children }: CategoryTree) =>
      children(parentId).findIndex((sibling) => sibling.id === id);
    land({ focusId: id, isShown: (next) => positionIn(next) !== positionIn(tree) });
    handleChange(() =>
      send(api.categories[':id'].place.$put({ param: { id }, json: { parentId, beforeId } })),
    );
  }

  /** Unfolds a category and all above it. */
  const reveal = (id: string | null) =>
    setClosed(new Set([...closed].filter((other) => !tree.isWithin(id, other))));

  function openDialog(dialog: Shown) {
    setLanding(null);
    open(dialog);
  }

  const landOn = (focusId: string | null, { id }: CategoryItem) =>
    land({ focusId, isShown: ({ byId }) => !byId.has(id) });

  function handleReplaced(category: CategoryItem, toId: string) {
    reveal(toId);
    landOn(toId, category);
  }

  function handleMoved({ id }: CategoryItem, parentId: string | null) {
    reveal(parentId);
    land({ focusId: id, isShown: ({ byId }) => byId.get(id)?.parentId === parentId });
  }

  function handleAdded({ id, name, parentId }: AddedCategory) {
    // It would be out of sight.
    setSearch('');
    reveal(parentId);
    land({ focusId: id, isShown: ({ byId }) => byId.has(id) });
    toast.success(`“${name}” is added`);
  }

  /** A new name can take it out of what the search finds. */
  const handleEdited = ({ id, name }: CategoryItem) =>
    land({ focusId: id, isShown: ({ byId }) => byId.get(id)?.name !== name });

  function handleDeleted(category: CategoryItem, replacementId?: string | null) {
    if (replacementId) return handleReplaced(category, replacementId);
    landOn(neighbourOf(tree, category), category);
  }

  const focusId = landing?.isShown(tree) ? landing.focusId : null;
  const isOutOfSight = focusId !== null && inSearch !== null && !inSearch.has(focusId);
  const focusSearch = useEffectEvent(() => {
    if (isFocusFree()) searchField.current?.focus();
    setLanding(null);
  });
  useEffect(() => {
    if (isOutOfSight) focusSearch();
  }, [isOutOfSight]);
  // The menu of that row gives the focus to the table, whose keys then go on from that row. Whoever
  // went to another row while the list was on its way stays there.
  const showLanding = useEffectEvent(() => {
    const active = activeRow();
    const isHere = document.activeElement?.closest('[role=treegrid]');
    if (!focusId || (active && active !== landing?.activeBefore)) return;
    if (isHere || isFocusFree()) table.current?.showRow(focusId);
  });
  useEffect(() => {
    if (focusId && !isOutOfSight) showLanding();
  }, [focusId, isOutOfSight]);

  const isBusy = isSending || change.isPending || isFetching;
  const childrenOf = (id: string | null) =>
    tree.children(id).filter((category) => !inSearch || inSearch.has(category.id));
  // biome-ignore lint/correctness/useExhaustiveDependencies: it goes by the tree and the search
  const rows = useMemo(
    () => categoryKinds.flatMap((kind) => childrenOf(null).filter((root) => root.kind === kind)),
    [tree, inSearch],
  );
  // All that a search finds is in sight.
  const opened = useMemo(
    () => new Set((data ?? []).map(({ id }) => id).filter((id) => inSearch || !closed.has(id))),
    [data, inSearch, closed],
  );

  const usageOf = ({ id, name, transactionCount }: CategoryItem) => (
    <UsageLink name={name} count={transactionCount} filter={{ categoryIds: [id] }} shortcut="T" />
  );
  const menuOf = (category: CategoryItem) => {
    const { id, name, ownHidden, systemKey } = category;
    // The top level is a list for each kind.
    const siblings = tree
      .children(category.parentId)
      .filter((sibling) => sibling.kind === category.kind);
    const index = siblings.indexOf(category);
    // Among the few that a search leaves, the next place is not the one it seems to be.
    const isFirst = index === 0 || inSearch !== null;
    const isLast = index === siblings.length - 1 || inSearch !== null;
    const placeAt = (position: number) => handlePlace(category, siblings[position]?.id ?? null);
    const isFiledIn = Object.values(category.filedBy).some((count) => count > 0);
    return (
      <RowMenu
        name={name}
        shortcut="M"
        autoFocus={id === focusId}
        onAutoFocus={() => setLanding(null)}
        isBusy={isBusy}
      >
        <RowAction onClick={() => openDialog({ name: 'edit', category })}>Edit…</RowAction>
        {tree.depth(id) < maxDepth && (
          <RowAction
            onClick={() => {
              // The new one should be in sight.
              if (!opened.has(id)) toggle(id);
              openDialog({ name: 'add', parentId: id });
            }}
          >
            Add one under it…
          </RowAction>
        )}
        <RowAction
          onClick={() =>
            !ownHidden && isFiledIn
              ? openDialog({ name: 'hide', category })
              : handleChange(() => setHidden(id, !ownHidden))
          }
        >
          {ownHidden ? 'Stop hiding' : 'Hide'}
        </RowAction>
        <DropdownMenuSeparator />
        {systemKey !== null ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel>
              Open Fin relies on this category, so it cannot be renamed, moved, merged or deleted.
            </DropdownMenuLabel>
          </DropdownMenuGroup>
        ) : (
          <>
            <RowAction disabled={isFirst} onClick={() => placeAt(0)}>
              Move to top
            </RowAction>
            <RowAction disabled={isFirst} onClick={() => placeAt(index - 1)}>
              Move up
            </RowAction>
            <RowAction disabled={isLast} onClick={() => placeAt(index + 2)}>
              Move down
            </RowAction>
            <RowAction disabled={isLast} onClick={() => placeAt(siblings.length)}>
              Move to bottom
            </RowAction>
            <RowAction onClick={() => openDialog({ name: 'move', category })}>
              Move elsewhere…
            </RowAction>
            <DropdownMenuSeparator />
            <RowAction onClick={() => openDialog({ name: 'merge', category })}>
              Merge into another…
            </RowAction>
            <RowAction
              variant="destructive"
              onClick={() => openDialog({ name: 'delete', category })}
            >
              Delete…
            </RowAction>
          </>
        )}
      </RowMenu>
    );
  };
  // The actions know the place of each category, so the columns change with the tree.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const columns = useMemo(
    (): DataColumn<CategoryItem>[] => [
      {
        id: 'name',
        header: 'Category',
        cell: (category) => <CategoryName category={category} />,
      },
      { id: 'usage', header: 'Transactions', width: 110, numeric: true, cell: usageOf },
      { id: 'actions', header: 'Actions', width: 76, align: 'end', cell: menuOf },
    ],
    [tree, inSearch, opened, isBusy, focusId],
  );

  return (
    <PageShell
      title="Categories"
      description="The tree that sorts your spending and income."
      actions={
        <>
          {parents.length > 0 && !inSearch && (
            <Button variant="outline" onClick={() => fold(isFolded ? [] : parents)}>
              {isFolded ? 'Unfold all' : 'Fold all'}
            </Button>
          )}
          <Button onClick={() => openDialog({ name: 'add', parentId: null })}>
            <Plus />
            Add category
          </Button>
        </>
      }
    >
      <div className="max-w-3xl">
        <DataTable
          ref={table}
          label="Categories"
          rows={rows}
          columns={columns}
          getRowId={({ id }) => id}
          getRowLabel={({ name }) => name}
          manualSort
          getSection={({ kind }) => ({ key: kind, label: <h2>{kindLabels[kind]}</h2> })}
          getSubRows={({ id }) => childrenOf(id)}
          tree={{ open: opened, onToggle: inSearch ? undefined : toggle }}
          keyHelp={keyHelp}
          cardKeyHelp={keyHelp}
          // Every category shows at once, so the page scrolls and not the table.
          className="max-h-none overscroll-auto"
          loading={isPending}
          error={
            !isPending &&
            !data && <ErrorState title="Your categories could not load" onRetry={() => refetch()} />
          }
          toolbar={
            data &&
            data.length > 0 && (
              <>
                <ListSearch
                  ref={searchField}
                  what="categories"
                  value={search}
                  onChange={handleSearch}
                />
                <SearchNote
                  found={inSearch && found.length}
                  of={plural(data.length, 'category', 'categories')}
                />
              </>
            )
          }
          empty={
            inSearch ? (
              <NoMatches
                noun="category"
                search={search}
                onClear={() => handleSearch('')}
                field={searchField}
              />
            ) : (
              <EmptyState
                icon={ListTree}
                title="No categories yet"
                description="Add one to start sorting your transactions."
              />
            )
          }
          renderCard={(category) => (
            <div className="-my-1.5 flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <CategoryName category={category} />
              </div>
              {usageOf(category)}
              {menuOf(category)}
            </div>
          )}
        />
      </div>
      {shown?.name === 'add' && (
        <CategoryForm
          key={key}
          {...props}
          tree={tree}
          parentId={shown.parentId}
          onAdded={handleAdded}
        />
      )}
      {shown?.name === 'edit' && (
        <CategoryForm
          key={key}
          {...props}
          tree={tree}
          category={shown.category}
          onEdited={() => handleEdited(shown.category)}
          onMerged={(toId) => handleReplaced(shown.category, toId)}
        />
      )}
      {shown?.name === 'move' && (
        <MoveDialog
          key={key}
          {...props}
          tree={tree}
          category={shown.category}
          onMoved={(parentId) => handleMoved(shown.category, parentId)}
        />
      )}
      {shown?.name === 'hide' && (
        <ConfirmDialog
          key={key}
          {...props}
          title={`Hide ${shown.category.name}?`}
          description={`${describeFiling(shown.category.filedBy)} at it or at what is under it. Pickers leave out what is hidden, but new transactions still go there that way.`}
          confirmLabel="Hide"
          onConfirm={() => {
            props.onOpenChange(false);
            handleChange(() => setHidden(shown.category.id, true));
          }}
        />
      )}
      {shown?.name === 'merge' && (
        <MergeCategory
          key={key}
          {...props}
          tree={tree}
          category={shown.category}
          onMerged={(toId) => handleReplaced(shown.category, toId)}
        />
      )}
      {shown?.name === 'delete' && (
        <DeleteCategory
          key={key}
          {...props}
          tree={tree}
          category={shown.category}
          onDeleted={(replacementId) => handleDeleted(shown.category, replacementId)}
        />
      )}
    </PageShell>
  );
}

const names = new Intl.ListFormat('en-CA', { type: 'conjunction' });

const setHidden = (id: string, hidden: boolean) =>
  send(api.categories[':id'].$patch({ param: { id }, json: { hidden } }));

/** For example "2 rules and 1 payee still point". */
function describeFiling({ rules, payees }: CategoryItem['filedBy']) {
  const parts = [rules > 0 && plural(rules, 'rule'), payees > 0 && plural(payees, 'payee')];
  const verb = rules + payees === 1 ? 'points' : 'point';
  return `${names.format(parts.filter((part) => part !== false))} still ${verb}`;
}

/** The one that comes to the place of a deleted category, or else the nearest. */
function neighbourOf(tree: CategoryTree, { id, parentId, kind }: CategoryItem): string | null {
  const siblings = tree.children(parentId);
  // The top level is a list for each kind.
  const list = siblings.filter((sibling) => sibling.kind === kind);
  const index = list.findIndex((sibling) => sibling.id === id);
  const next = tree.children(id)[0] ?? list[index + 1] ?? list[index - 1];
  return next?.id ?? parentId ?? siblings.find((sibling) => sibling.id !== id)?.id ?? null;
}

function CategoryName({ category }: { category: CategoryItem }) {
  const { name, parentId, colour, hidden, ownHidden, systemKey } = category;
  const Icon = categoryIcon(category.icon);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon
        aria-hidden
        className={cn('size-4 shrink-0', hidden && 'opacity-50')}
        style={{ color: colour ? seriesColor(colour) : undefined }}
      />
      <span
        className={cn(
          'truncate',
          parentId === null && 'font-medium',
          hidden && 'text-muted-foreground',
        )}
      >
        {name}
      </span>
      {ownHidden && <Badge variant="outline">Hidden</Badge>}
      {systemKey !== null && (
        <Lock
          role="img"
          aria-label="Used by Open Fin"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      )}
    </span>
  );
}

interface ReplaceProps extends DialogProps {
  tree: CategoryTree;
  category: CategoryItem;
}

const listNames = (categories: CategoryItem[]) => names.format(categories.map(({ name }) => name));
const describeChildren = (children: CategoryItem[]) =>
  children.length > 3
    ? `The ${children.length} categories under it move`
    : `${listNames(children)} ${children.length === 1 ? 'moves' : 'move'}`;

function MergeCategory({
  tree,
  category,
  ...dialog
}: ReplaceProps & { onMerged: (toId: string) => void }) {
  const { id, name } = category;
  const children = tree.children(id);
  const { merge, planNote } = useMerge(category, dialog.open);
  const notes = [
    children.length > 0 && `${describeChildren(children)} along, under the one you choose.`,
    planNote?.('the one you choose'),
  ].filter(Boolean);
  return (
    <MergeDialog
      {...dialog}
      feature="categories"
      names={[name]}
      note={notes.length > 0 ? notes.join(' ') : undefined}
      picker={(target) => (
        <CategoryPicker
          {...target}
          label="Category"
          includeTransfers
          offers={(other) => !tree.whyNot(id, 'merge', other.id)}
        />
      )}
      merge={merge}
    />
  );
}

function DeleteCategory({
  tree,
  category,
  ...dialog
}: ReplaceProps & { onDeleted: (replacementId?: string | null) => void }) {
  const { id, kind, parentId } = category;
  const children = tree.children(id);
  /** Those that will not be under what takes its place, as they were under this one. */
  const leftBy = (replacementId: string | null) =>
    replacementId && tree.isWithin(parentId, replacementId)
      ? []
      : children.filter((child) => child.id !== replacementId);
  return (
    <DeleteDialog
      {...dialog}
      feature="categories"
      record={category}
      usage={() => send(api.categories[':id'].usage.$get({ param: { id } }))}
      replacement={(target, usage) => (
        <CategoryPicker
          {...target}
          label="Use this instead"
          includeTransfers
          // An item of the plan is about a category, and means nothing without one. A transfer
          // without one would count as income or spending.
          allowNone={usage.planned === 0 && kind !== 'transfer'}
          offers={(other) => !tree.whyNot(id, 'replace', other.id)}
        />
      )}
      consequence={({ planned, inBin }, replacementId) => {
        const left = leftBy(replacementId);
        const instead = tree.byId.get(replacementId ?? '');
        return (
          <>
            {children.length > 0 && (
              <p>{describeChildren(children)} up one level, into its place.</p>
            )}
            {planned > 0 && left.length > 0 && (
              <p>
                What you planned for it will no longer cover{' '}
                {left.length > 3 ? 'what is under it' : listNames(left)}.
              </p>
            )}
            {inBin > 0 && replacementId && (
              <p>{comesBack(inBin, instead ? `in ${instead.name}` : 'without a category')}</p>
            )}
          </>
        );
      }}
      remove={(replacementId, { inBin }) =>
        send(api.categories[':id'].$delete({ param: { id }, json: { replacementId, inBin } }))
      }
    />
  );
}
