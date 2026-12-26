import { zodResolver } from '@hookform/resolvers/zod';
import { useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { type CategoryItem, maxDepth, type treeOf } from '@/shared/categories';
import { idSchema } from '@/shared/ids';
import { categoryKinds } from '@/shared/lists';
import { recordColour, recordName } from '@/shared/records';
import { ColorSwatchPicker, IconPicker } from '@/web/components/appearance-pickers';
import { CategoryPicker } from '@/web/components/category-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import { api, send } from '@/web/lib/api';
import { kindLabels } from '@/web/lib/kind-labels';
import { clashIn, type DialogProps, useRecordChange } from '../records/changes';
import { formErrors, NameField } from '../records/dialogs';
import { isFocusFree } from '../records/parts';
import { useMerge } from './api';

export type CategoryTree = ReturnType<typeof treeOf<CategoryItem>>;

const schema = z.object({
  name: recordName,
  parentId: idSchema.nullable(),
  kind: z.enum(categoryKinds),
  colour: recordColour,
  icon: z.string().nullable(),
});
type Values = z.infer<typeof schema>;

const kinds = categoryKinds.map((value) => ({ value, label: kindLabels[value] }));

export type AddedCategory = Pick<CategoryItem, 'id' | 'name' | 'parentId'>;

interface CategoryFormProps extends DialogProps {
  tree: CategoryTree;
  /** The category to edit. Without one the form adds a category. */
  category?: CategoryItem;
  /** Where a new one goes first. */
  parentId?: string | null;
  onAdded?: (added: AddedCategory) => void;
  onEdited?: () => void;
  onMerged?: (toId: string) => void;
}

/** Give it another `key` each time it opens. */
export function CategoryForm(props: CategoryFormProps) {
  const { tree, category, parentId = null, onAdded, onEdited, onMerged, ...dialog } = props;
  const { control, formState, getValues, handleSubmit, watch } = useForm<Values>({
    defaultValues: {
      name: category?.name ?? '',
      parentId: category ? category.parentId : parentId,
      kind: category?.kind ?? 'expense',
      colour: category?.ownColour ?? null,
      icon: category?.icon ?? null,
    },
    resolver: zodResolver(schema),
  });
  const close = () => dialog.onOpenChange(false);
  const isAdded = useRef(false);
  const change = useRecordChange<{ id: string } | null>('categories', (added) => {
    close();
    if (!added) return onEdited?.();
    isAdded.current = true;
    const { name, parentId } = getValues();
    onAdded?.({ id: added.id, name: name.trim(), parentId });
  });
  const save = handleSubmit(({ parentId, kind, ...look }) =>
    change.mutate(() =>
      category
        ? send(api.categories[':id'].$patch({ param: { id: category.id }, json: look }))
        : send(
            api.categories.$post({
              json: { ...look, parentId, ...(parentId === null && { kind }) },
            }),
          ),
    ),
  );
  const parent = tree.byId.get(watch('parentId') ?? '');
  const isSystem = Boolean(category?.systemKey);
  const hasOtherChanges = Boolean(formState.dirtyFields.colour || formState.dirtyFields.icon);
  // Two at the top level can be of different kinds, which cannot be merged.
  const canMerge =
    !isSystem && tree.byId.get(clashIn(change.error)?.id ?? '')?.kind === category?.kind;
  const { merge, planNote } = useMerge(
    category ?? { id: '', name: '' },
    dialog.open && Boolean(category && canMerge && clashIn(change.error)),
  );

  return (
    <FormDialog
      {...dialog}
      title={category ? 'Edit category' : 'Add a category'}
      submitLabel={category ? 'Save' : 'Add category'}
      onSubmit={save}
      pending={change.isPending}
      dirty={formState.isDirty}
      errors={formErrors(change.error)}
      // The row of a new one takes it once the list has it. After a merge, the row that was kept can
      // have it before this has faded out, and the one that opened this is gone.
      finalFocus={() => (isAdded.current || !isFocusFree() ? false : null)}
    >
      <Controller
        control={control}
        name="name"
        render={(controls) => (
          <NameField
            {...controls}
            feature="categories"
            hint={isSystem && 'Open Fin relies on this category, so its name stays.'}
            readOnly={isSystem}
            saveError={change.error}
            self={canMerge ? category : undefined}
            hasOtherChanges={hasOtherChanges}
            mergeNote={planNote}
            merge={merge}
            onMerged={(toId) => {
              close();
              onMerged?.(toId);
            }}
          />
        )}
      />
      {!category && (
        <Controller
          control={control}
          name="parentId"
          render={({ field }) => (
            <ParentField {...field} offers={({ id }) => tree.depth(id) < maxDepth} />
          )}
        />
      )}
      {!category && !parent && (
        <Controller
          control={control}
          name="kind"
          render={({ field: { value, onChange } }) => (
            <Field label="Kind" hint="Everything you put under it has the same kind.">
              <SegmentedControl label="Kind" options={kinds} value={value} onChange={onChange} />
            </Field>
          )}
        />
      )}
      {category && (
        <Field label="Kind" hint="A category keeps the kind it was added with.">
          {(tied) => <Input readOnly value={kindLabels[category.kind]} {...tied} />}
        </Field>
      )}
      <Controller
        control={control}
        name="colour"
        render={({ field: { value, onChange } }) => (
          <Field
            label="Colour"
            hint={
              value === null &&
              `${parent ? `Same as ${parent.name}` : 'None'}, unless you choose one.`
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <ColorSwatchPicker label="Colour" value={value} onChange={onChange} />
              {value !== null && (
                <EditButton variant="ghost" size="sm" onClick={() => onChange(null)}>
                  {parent ? `Same as ${parent.name}` : 'No colour'}
                </EditButton>
              )}
            </div>
          </Field>
        )}
      />
      <Controller
        control={control}
        name="icon"
        render={({ field: { value, onChange } }) => (
          <Field label="Icon">
            <div className="space-y-2">
              <IconPicker label="Icon" value={value} onChange={onChange} />
              {value !== null && (
                <EditButton variant="ghost" size="sm" onClick={() => onChange(null)}>
                  No icon
                </EditButton>
              )}
            </div>
          </Field>
        )}
      />
    </FormDialog>
  );
}

interface ParentFieldProps {
  value: string | null;
  onChange: (id: string | null) => void;
  offers: (category: { id: string }) => boolean;
  emptyText?: string;
}

/** The category it goes under, or none for the top level. */
function ParentField({ value, onChange, offers, emptyText }: ParentFieldProps) {
  return (
    <Field label="Under">
      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <CategoryPicker
          label="Under"
          placeholder="Nothing: at the top level"
          includeTransfers
          includeHidden
          value={value}
          onChange={onChange}
          offers={offers}
          emptyText={emptyText}
        />
        {value !== null && (
          <EditButton variant="ghost" onClick={() => onChange(null)}>
            Top level
          </EditButton>
        )}
      </div>
    </Field>
  );
}

interface MoveDialogProps extends DialogProps {
  tree: CategoryTree;
  category: CategoryItem;
  onMoved: (parentId: string | null) => void;
}

/** Puts a category, with all under it, in another place of the same kind. */
export function MoveDialog({ tree, category, onMoved, ...dialog }: MoveDialogProps) {
  const { id, name } = category;
  const [parentId, setParentId] = useState(category.parentId);
  const change = useRecordChange('categories', () => {
    dialog.onOpenChange(false);
    onMoved(parentId);
  });
  const json = { parentId, beforeId: null };
  // Any other one at the top level has room for all but a category that is as deep as they go.
  const isTooDeep = [...tree.byId.keys()].some(
    (otherId) => tree.whyNot(id, 'move', otherId) === 'too_deep',
  );
  return (
    <FormDialog
      {...dialog}
      title={`Move ${name}`}
      description={
        tree.children(id).length > 0
          ? 'What is under it moves along. It can only go where the kind is the same.'
          : 'It can only go where the kind is the same.'
      }
      submitLabel="Move"
      pending={change.isPending}
      errors={change.error ? [change.error.message] : []}
      onSubmit={() =>
        parentId === category.parentId
          ? dialog.onOpenChange(false)
          : change.mutate(() => send(api.categories[':id'].place.$put({ param: { id }, json })))
      }
    >
      <ParentField
        value={parentId}
        onChange={(next) => {
          setParentId(next);
          // It was about the place chosen before.
          change.reset();
        }}
        offers={(other) => !tree.whyNot(id, 'move', other.id)}
        emptyText={
          isTooDeep
            ? `Categories go ${maxDepth} levels deep, and ${name} has ${maxDepth - 1} levels under it already.`
            : 'There is no other category of this kind.'
        }
      />
    </FormDialog>
  );
}
