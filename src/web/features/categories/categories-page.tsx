import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ChevronRight, ListTree, Lock, Plus } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { type CategoryItem, type CategoryPlace, maxDepth, treeOf } from '@/shared/categories';
import { categoryKinds } from '@/shared/lists';
import { CategoryPicker } from '@/web/components/category-picker';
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
import { type DialogProps, useDialogs, useRecordChange } from '../records/changes';
import { DeleteDialog, MergeDialog } from '../records/dialogs';
import { RowAction, RowMenu, UsageLink } from '../records/parts';
import { categoriesQuery, mergeCategory, usePlanNote } from './api';
import { CategoryForm, type CategoryTree, MoveDialog } from './category-form';

type Shown =
  | { name: 'add'; parentId: string | null }
  | { name: 'edit' | 'move' | 'merge' | 'delete'; category: CategoryItem };

/** What every row of the tree needs. */
interface TreeProps {
  tree: CategoryTree;
  closed: ReadonlySet<string>;
  onToggle: (id: string) => void;
  open: (dialog: Shown) => void;
  onChange: (request: () => Promise<unknown>) => void;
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

  function handleChange(request: () => Promise<unknown>) {
    setIsSending(true);
    change.mutate(request, { onSettled: () => setIsSending(false) });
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

  function handleDeleted(category: CategoryItem, replacementId?: string | null) {
    if (replacementId) return handleReplaced(category, replacementId);
    landOn(neighbourOf(tree, category), category);
  }

  return (
    <PageShell
      title="Categories"
      description="The tree that sorts your spending and income."
      actions={
        <>
          {parents.length > 0 && (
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
          {categoryKinds.map((kind) => (
            <KindSection
              key={kind}
              label={kindLabels[kind]}
              roots={tree.children(null).filter((category) => category.kind === kind)}
              {...{ tree, closed, onToggle: toggle, open: openDialog }}
              onChange={handleChange}
              isBusy={isSending || change.isPending || isFetching}
              focusId={landing?.isShown(tree) ? landing.focusId : null}
              onFocused={() => setLanding(null)}
            />
          ))}
        </div>
      )}
      {shown?.name === 'add' && (
        <CategoryForm key={key} {...props} tree={tree} parentId={shown.parentId} onAdded={reveal} />
      )}
      {shown?.name === 'edit' && (
        <CategoryForm
          key={key}
          {...props}
          tree={tree}
          category={shown.category}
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
  /** The one above it in the list, if any, and the next two below it. */
  before: CategoryItem | undefined;
  after: CategoryItem[];
}

const indents = ['pl-2', 'pl-8', 'pl-14'];

function CategoryRow({ category, before, after, ...rest }: CategoryRowProps) {
  const { tree, closed, onToggle, open, onChange, isBusy, focusId, onFocused } = rest;
  const { id, name, colour, hidden, ownHidden, systemKey, parentId } = category;
  const children = tree.children(id);
  const depth = tree.depth(id);
  const isOpen = !closed.has(id);
  const Icon = categoryIcon(category.icon);
  const isSystem = systemKey !== null;

  const place = (json: CategoryPlace) =>
    onChange(() => send(api.categories[':id'].place.$put({ param: { id }, json })));
  const hide = () =>
    onChange(() =>
      send(api.categories[':id'].$patch({ param: { id }, json: { hidden: !ownHidden } })),
    );

  return (
    <li>
      <div
        className={cn(
          'flex min-h-10 items-center gap-2 pr-2 hover:bg-muted/50 max-md:min-h-11',
          indents[depth - 1],
        )}
      >
        {children.length > 0 ? (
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
          <RowAction onClick={hide}>{ownHidden ? 'Stop hiding' : 'Hide'}</RowAction>
          <DropdownMenuSeparator />
          {isSystem ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                Open Fin relies on this category, so it cannot be renamed, moved, merged or deleted.
              </DropdownMenuLabel>
            </DropdownMenuGroup>
          ) : (
            <>
              <RowAction
                disabled={!before}
                onClick={() => before && place({ parentId, beforeId: before.id })}
              >
                Move up
              </RowAction>
              <RowAction
                disabled={after.length === 0}
                onClick={() => place({ parentId, beforeId: after[1]?.id ?? null })}
              >
                Move down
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

const names = new Intl.ListFormat('en-CA', { type: 'conjunction' });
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
  const planNote = usePlanNote(category);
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
      merge={(toId) => mergeCategory(id, toId)}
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
