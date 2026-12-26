import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ChevronRight, ListTree, Lock, Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type CategoryItem, maxDepth, treeOf } from '@/shared/categories';
import { categoryKinds } from '@/shared/lists';
import { matchText } from '@/shared/names';
import { CategoryPicker } from '@/web/components/category-picker';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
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
import { DeleteDialog, MergeDialog } from '../records/dialogs';
import { ListSearch, NoMatches, SearchNote } from '../records/list-search';
import { isFocusFree, RowAction, RowMenu, UsageLink } from '../records/parts';
import { categoriesQuery, useMerge } from './api';
import { type AddedCategory, CategoryForm, type CategoryTree, MoveDialog } from './category-form';

type Shown =
  | { name: 'add'; parentId: string | null }
  | { name: 'edit' | 'move' | 'hide' | 'merge' | 'delete'; category: CategoryItem };

/** What every row of the tree needs. */
interface TreeProps {
  tree: CategoryTree;
  /** What a search leaves of the tree: the ones it found and all above them. Null without a search. */
  inSearch: ReadonlySet<string> | null;
  closed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  open: (dialog: Shown) => void;
  onChange: (request: () => Promise<unknown>) => void;
  /** Puts a category elsewhere among those beside it: in front of `beforeId`, or last. */
  onPlace: (category: CategoryItem, beforeId: string | null) => void;
  /** From a change until the rows show it. They cannot be changed again before that. */
  isBusy: boolean;
  /** Whose row takes the focus from one that is gone. */
  focusId: string | null;
  onFocused: () => void;
}

/** Where the focus goes after a change, once the tree shows that change. */
interface Landing {
  focusId: string | null;
  isShown: (tree: CategoryTree) => boolean;
}

export function CategoriesPage() {
  const { data, isPending, isFetching, refetch } = useQuery(categoriesQuery);
  const tree = useMemo(() => treeOf(data ?? []), [data]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { shown, key, open, props } = useDialogs<Shown>();
  const [landing, setLanding] = useState<Landing | null>(null);
  const change = useRecordChange('categories');
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  const wanted = matchText(search);
  const found = useMemo(
    () => (data ?? []).filter(({ name }) => matchText(name).includes(wanted)),
    [data, wanted],
  );
  const inSearch = useMemo(() => {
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
    setLanding({ focusId: id, isShown: (next) => positionIn(next) !== positionIn(tree) });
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
    setLanding({ focusId, isShown: ({ byId }) => !byId.has(id) });

  function handleReplaced(category: CategoryItem, toId: string) {
    reveal(toId);
    landOn(toId, category);
  }

  function handleMoved({ id }: CategoryItem, parentId: string | null) {
    reveal(parentId);
    setLanding({ focusId: id, isShown: ({ byId }) => byId.get(id)?.parentId === parentId });
  }

  function handleAdded({ id, name, parentId }: AddedCategory) {
    // It would be out of sight.
    setSearch('');
    reveal(parentId);
    setLanding({ focusId: id, isShown: ({ byId }) => byId.has(id) });
    toast.success(`“${name}” is added`);
  }

  /** A new name can take it out of what the search finds. */
  const handleEdited = ({ id, name }: CategoryItem) =>
    setLanding({ focusId: id, isShown: ({ byId }) => byId.get(id)?.name !== name });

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
      {isPending ? (
        <LoadingState label="Loading categories" />
      ) : !data ? (
        <ErrorState title="Your categories could not load" onRetry={() => refetch()} />
      ) : data.length === 0 ? (
        <EmptyState
          icon={ListTree}
          title="No categories yet"
          description="Add one to start sorting your transactions."
        />
      ) : (
        <div className="max-w-3xl space-y-6">
          <div className="flex flex-wrap gap-2">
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
          </div>
          {inSearch?.size === 0 && (
            <NoMatches
              noun="category"
              search={search}
              onClear={() => handleSearch('')}
              field={searchField}
            />
          )}
          {categoryKinds.map((kind) => (
            <KindSection
              key={kind}
              label={kindLabels[kind]}
              roots={tree
                .children(null)
                .filter((category) => category.kind === kind && isInSearch(category, inSearch))}
              {...{ tree, inSearch, closed, onToggle: toggle, open: openDialog }}
              onChange={handleChange}
              onPlace={handlePlace}
              isBusy={isSending || change.isPending || isFetching}
              focusId={focusId}
              onFocused={() => setLanding(null)}
            />
          ))}
        </div>
      )}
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

const isInSearch = ({ id }: CategoryItem, inSearch: TreeProps['inSearch']) =>
  !inSearch || inSearch.has(id);

/** The one that comes to the place of a deleted category, or else the nearest. */
function neighbourOf(tree: CategoryTree, { id, parentId, kind }: CategoryItem): string | null {
  const siblings = tree.children(parentId);
  // The top level is a list for each kind.
  const list = siblings.filter((sibling) => sibling.kind === kind);
  const index = list.findIndex((sibling) => sibling.id === id);
  const next = tree.children(id)[0] ?? list[index + 1] ?? list[index - 1];
  return next?.id ?? parentId ?? siblings.find((sibling) => sibling.id !== id)?.id ?? null;
}

function KindSection({
  label,
  roots,
  ...rest
}: TreeProps & { label: string; roots: CategoryItem[] }) {
  const id = useId();
  if (roots.length === 0) return null;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex items-baseline justify-between gap-3 pr-12">
        <h2 id={id} className="text-base">
          {label}
        </h2>
        <span aria-hidden className="text-xs text-muted-foreground">
          Transactions
        </span>
      </div>
      <CategoryList {...rest} categories={roots} className="rounded-xl border bg-card py-1" />
    </section>
  );
}

function CategoryList({
  categories,
  className,
  ...rest
}: TreeProps & { categories: CategoryItem[]; className?: string }) {
  return (
    <ul className={className}>
      {categories.map((category, index) => (
        <CategoryRow
          key={category.id}
          category={category}
          first={categories[0]}
          before={categories[index - 1]}
          after={categories.slice(index + 1, index + 3)}
          {...rest}
        />
      ))}
    </ul>
  );
}

interface CategoryRowProps extends TreeProps {
  category: CategoryItem;
  /** The first one of the list, the one above it, if any, and the next two below it. */
  first: CategoryItem | undefined;
  before: CategoryItem | undefined;
  after: CategoryItem[];
}

const indents = ['pl-2', 'pl-8', 'pl-14'];

function CategoryRow({ category, first, before, after, ...rest }: CategoryRowProps) {
  const { tree, inSearch, closed, onToggle, open, onChange, onPlace } = rest;
  const { isBusy, focusId, onFocused } = rest;
  const { id, name, colour, hidden, ownHidden, systemKey } = category;
  const children = tree.children(id).filter((child) => isInSearch(child, inSearch));
  const depth = tree.depth(id);
  // All that a search finds is in sight.
  const isOpen = inSearch !== null || !closed.has(id);
  const Icon = categoryIcon(category.icon);
  const isSystem = systemKey !== null;

  // Among the few that a search leaves, the next place is not the one it seems to be.
  const isFirst = !before || inSearch !== null;
  const isLast = after.length === 0 || inSearch !== null;
  const isFiledIn = Object.values(category.filedBy).some((count) => count > 0);

  return (
    <li>
      <div
        className={cn(
          'flex min-h-10 items-center gap-2 pr-2 hover:bg-muted/50 max-md:min-h-11',
          indents[depth - 1],
        )}
      >
        {children.length > 0 && !inSearch ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={isOpen}
            aria-label={`What is under ${name}`}
            onClick={() => onToggle(id)}
          >
            <ChevronRight className={cn('transition-transform', isOpen && 'rotate-90')} />
          </Button>
        ) : (
          <span className="size-7 shrink-0" />
        )}
        <Icon
          aria-hidden
          className={cn('size-4 shrink-0', hidden && 'opacity-50')}
          style={{ color: colour ? seriesColor(colour) : undefined }}
        />
        <span
          className={cn(
            'min-w-0 truncate',
            depth === 1 && 'font-medium',
            hidden && 'text-muted-foreground',
          )}
        >
          {name}
        </span>
        {ownHidden && <Badge variant="outline">Hidden</Badge>}
        {isSystem && (
          <Lock
            role="img"
            aria-label="Used by Open Fin"
            className="size-3.5 text-muted-foreground"
          />
        )}
        <span className="ml-auto shrink-0">
          <UsageLink name={name} count={category.transactionCount} filter={{ categoryIds: [id] }} />
        </span>
        <RowMenu name={name} autoFocus={id === focusId} onAutoFocus={onFocused} isBusy={isBusy}>
          <RowAction onClick={() => open({ name: 'edit', category })}>Edit…</RowAction>
          {depth < maxDepth && (
            <RowAction
              onClick={() => {
                // The new one should be in sight.
                if (!isOpen) onToggle(id);
                open({ name: 'add', parentId: id });
              }}
            >
              Add one under it…
            </RowAction>
          )}
          <RowAction
            onClick={() =>
              !ownHidden && isFiledIn
                ? open({ name: 'hide', category })
                : onChange(() => setHidden(id, !ownHidden))
            }
          >
            {ownHidden ? 'Stop hiding' : 'Hide'}
          </RowAction>
          <DropdownMenuSeparator />
          {isSystem ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                Open Fin relies on this category, so it cannot be renamed, moved, merged or deleted.
              </DropdownMenuLabel>
            </DropdownMenuGroup>
          ) : (
            <>
              <RowAction disabled={isFirst} onClick={() => first && onPlace(category, first.id)}>
                Move to top
              </RowAction>
              <RowAction disabled={isFirst} onClick={() => before && onPlace(category, before.id)}>
                Move up
              </RowAction>
              <RowAction disabled={isLast} onClick={() => onPlace(category, after[1]?.id ?? null)}>
                Move down
              </RowAction>
              <RowAction disabled={isLast} onClick={() => onPlace(category, null)}>
                Move to bottom
              </RowAction>
              <RowAction onClick={() => open({ name: 'move', category })}>
                Move elsewhere…
              </RowAction>
              <DropdownMenuSeparator />
              <RowAction onClick={() => open({ name: 'merge', category })}>
                Merge into another…
              </RowAction>
              <RowAction variant="destructive" onClick={() => open({ name: 'delete', category })}>
                Delete…
              </RowAction>
            </>
          )}
        </RowMenu>
      </div>
      {isOpen && children.length > 0 && <CategoryList {...rest} categories={children} />}
    </li>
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
      consequence={({ planned }, replacementId) => {
        const left = leftBy(replacementId);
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
          </>
        );
      }}
      remove={(replacementId) =>
        send(api.categories[':id'].$delete({ param: { id }, json: { replacementId } }))
      }
    />
  );
}
