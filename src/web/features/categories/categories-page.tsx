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
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/web/components/ui/dropdown-menu';
import { api, send } from '@/web/lib/api';
import { categoryIcon } from '@/web/lib/category-icons';
import { seriesColor } from '@/web/lib/chart-colors';
import { kindLabels } from '@/web/lib/kind-labels';
import { type DialogProps, useDialogs, useRecordChange } from '../records/changes';
import { DeleteDialog, MergeDialog } from '../records/dialogs';
import { RowMenu, UsageLink } from '../records/parts';
import { categoriesQuery, mergeCategory } from './api';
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
  /** The one just put elsewhere, whose row is a new one there. */
  movedId: string | null;
}

export function CategoriesPage() {
  const { data, isPending, refetch } = useQuery(categoriesQuery);
  const tree = useMemo(() => treeOf(data ?? []), [data]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const { shown, key, open, props } = useDialogs<Shown>();
  const movedId = shown?.name === 'move' ? shown.category.id : null;
  const parents = (data ?? []).filter(({ id }) => tree.children(id).length > 0);

  function toggle(id: string) {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    setClosed(next);
  }

  return (
    <PageShell
      title="Categories"
      description="The tree that sorts your spending and income."
      actions={
        <>
          {parents.length > 0 && (
            <Button
              variant="outline"
              onClick={() => setClosed(new Set(closed.size > 0 ? [] : parents.map(({ id }) => id)))}
            >
              {closed.size > 0 ? 'Unfold all' : 'Fold all'}
            </Button>
          )}
          <Button onClick={() => open({ name: 'add', parentId: null })}>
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
              {...{ tree, closed, onToggle: toggle, open, movedId }}
            />
          ))}
        </div>
      )}
      {shown?.name === 'add' && (
        <CategoryForm key={key} {...props} tree={tree} parentId={shown.parentId} />
      )}
      {shown?.name === 'edit' && (
        <CategoryForm key={key} {...props} tree={tree} category={shown.category} />
      )}
      {shown?.name === 'move' && (
        <MoveDialog key={key} {...props} tree={tree} category={shown.category} />
      )}
      {shown?.name === 'merge' && (
        <MergeCategory key={key} {...props} tree={tree} category={shown.category} />
      )}
      {shown?.name === 'delete' && (
        <DeleteCategory key={key} {...props} tree={tree} category={shown.category} />
      )}
    </PageShell>
  );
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
  const { tree, closed, onToggle, open, movedId } = rest;
  const { id, name, colour, hidden, ownHidden, systemKey, parentId } = category;
  const change = useRecordChange('categories');
  const children = tree.children(id);
  const depth = tree.depth(id);
  const isOpen = !closed.has(id);
  const Icon = categoryIcon(category.icon);
  const isSystem = systemKey !== null;

  const place = (json: CategoryPlace) =>
    change.mutate(() => send(api.categories[':id'].place.$put({ param: { id }, json })));
  const hide = () =>
    change.mutate(() =>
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
        <RowMenu name={name} autoFocus={id === movedId}>
          <DropdownMenuItem onClick={() => open({ name: 'edit', category })}>
            Edit…
          </DropdownMenuItem>
          {depth < maxDepth && (
            <DropdownMenuItem
              onClick={() => {
                // The new one should be in sight.
                if (!isOpen) onToggle(id);
                open({ name: 'add', parentId: id });
              }}
            >
              Add one under it…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={hide}>{ownHidden ? 'Stop hiding' : 'Hide'}</DropdownMenuItem>
          <DropdownMenuSeparator />
          {isSystem ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                Open Fin relies on this category, so it cannot be renamed, moved, merged or deleted.
              </DropdownMenuLabel>
            </DropdownMenuGroup>
          ) : (
            <>
              <DropdownMenuItem
                disabled={!before}
                onClick={() => before && place({ parentId, beforeId: before.id })}
              >
                Move up
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={after.length === 0}
                onClick={() => place({ parentId, beforeId: after[1]?.id ?? null })}
              >
                Move down
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => open({ name: 'move', category })}>
                Move elsewhere…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => open({ name: 'merge', category })}>
                Merge into another…
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => open({ name: 'delete', category })}
              >
                Delete…
              </DropdownMenuItem>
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
const describeChildren = (children: CategoryItem[]) =>
  children.length > 3
    ? `The ${children.length} categories under it move`
    : `${names.format(children.map(({ name }) => name))} ${children.length === 1 ? 'moves' : 'move'}`;

/** What can take the place of a category: one of the same kind, and not one under it. */
const canReplace =
  (tree: CategoryTree, { id, kind }: CategoryItem) =>
  (other: { id: string }) =>
    tree.byId.get(other.id)?.kind === kind && !tree.isWithin(other.id, id);

function MergeCategory({ tree, category, ...dialog }: ReplaceProps) {
  const { id, name } = category;
  const children = tree.children(id);
  const isAllowed = canReplace(tree, category);
  // What is under it comes along, and has to fit there.
  const fits = (other: { id: string }) => tree.depth(other.id) + tree.height(id) - 1 <= maxDepth;
  return (
    <MergeDialog
      {...dialog}
      feature="categories"
      names={[name]}
      note={
        children.length > 0
          ? `${describeChildren(children)} along, under the one you choose.`
          : undefined
      }
      picker={(target) => (
        <CategoryPicker
          {...target}
          label="Category"
          includeTransfers
          offers={(other) => isAllowed(other) && fits(other)}
        />
      )}
      merge={(toId) => mergeCategory(id, toId)}
    />
  );
}

function DeleteCategory({ tree, category, ...dialog }: ReplaceProps) {
  const { id } = category;
  const children = tree.children(id);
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
          // An item of the plan is about a category, and means nothing without one.
          allowNone={usage.planned === 0}
          offers={canReplace(tree, category)}
        />
      )}
      consequence={() =>
        children.length > 0 && <p>{describeChildren(children)} up one level, into its place.</p>
      }
      remove={(replacementId) =>
        send(api.categories[':id'].$delete({ param: { id }, json: { replacementId } }))
      }
    />
  );
}
