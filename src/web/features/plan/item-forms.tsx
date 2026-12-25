import { zodResolver } from '@hookform/resolvers/zod';
import { useId, useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import type { Currency } from '@/shared/money';
import type { PlannedRow } from '@/shared/plan';
import { type ItemCreate, type ItemUpdate, itemCreate } from '@/shared/plan-api';
import { CategoryPicker } from '@/web/components/category-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import { Switch } from '@/web/components/ui/switch';
import type { DialogProps } from '@/web/features/records/changes';
import { ApiError } from '@/web/lib/api';
import { formatMonth } from '@/web/lib/date-text';
import { usePlanChange, whyRefused } from './queries';

export interface PlanDialogProps extends DialogProps {
  month: string;
  currency: Currency;
  finalFocus?: () => HTMLElement | null;
}
export type VersionedRow = PlannedRow & { version: string };

/** What a field holds until it is filled in. The schema says what is missing. */
type ItemValues = Omit<Required<ItemCreate>, 'openingRollover' | 'categoryId' | 'target'> & {
  categoryId: string | null;
  target: number | null;
};

interface ItemFormProps extends PlanDialogProps {
  /** The item to change. Without one the form adds a new one. */
  row?: VersionedRow;
  nameOf: (row: PlannedRow) => string;
}

/** Give it another `key` each time it opens, like the other forms here. */
export function ItemForm({ row, nameOf, month, currency, ...dialog }: ItemFormProps) {
  const switchId = useId();
  const isOnce = row?.once ?? false;
  const { control, formState, handleSubmit, register, setValue, watch } = useForm<ItemValues>({
    defaultValues: {
      ...{ name: row?.name ?? '', categoryId: row?.categoryId ?? null, currency },
      target: row ? (row.usualTarget ?? row.target) : null,
      ...{ rollover: row?.rollover ?? false, once: isOnce, startMonth: month },
    },
    resolver: zodResolver(itemCreate) as unknown as Resolver<ItemValues>,
  });
  const { dirtyFields, errors, isDirty } = formState;
  const [once, rollover, categoryId] = watch(['once', 'rollover', 'categoryId']);
  const overBefore = Math.max(0, 0 - (row?.rolloverIn ?? 0));
  const isCutOff = !rollover || (categoryId !== row?.categoryId && !row?.hasOwnRollover);
  const save = usePlanChange(() => dialog.onOpenChange(false));
  const isTaken = save.error instanceof ApiError && save.error.code === 'category_planned';

  const submit = handleSubmit((values) => {
    const json = values as ItemCreate;
    if (!row) {
      const done = `The item is in the plan ${once ? 'for' : 'from'} ${formatMonth(month)}${once ? '' : ' on'}`;
      return save.mutate({ kind: 'add', json, done, failed: 'The item is not added' });
    }
    const { name, categoryId, target, rollover } = json;
    const all = { name, categoryId, target, rollover };
    const changed = Object.entries(all).filter(([key]) => dirtyFields[key as keyof ItemValues]);
    if (changed.length === 0) return dialog.onOpenChange(false);
    const changes: ItemUpdate = { ...Object.fromEntries(changed), month, version: row.version };
    save.mutate({
      ...{ kind: 'edit', id: row.id, json: changes },
      ...{ done: `${nameOf(row)} is changed`, failed: `${nameOf(row)} is not changed` },
    });
  });

  return (
    <FormDialog
      {...dialog}
      title={row ? `Edit ${nameOf(row)}` : 'Plan spending'}
      description={
        !row
          ? 'Sets money aside for a category and everything under it.'
          : isOnce
            ? `Planned for ${formatMonth(month)} only.`
            : row.endMonth === null
              ? `Changes the plan from ${formatMonth(month)} on. The amounts of the months before stay as they are.`
              : `Changes the plan from ${formatMonth(month)} to ${formatMonth(row.endMonth)}. The amounts of the other months stay as they are.`
      }
      onSubmit={submit}
      submitLabel={row ? 'Save' : 'Add to plan'}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error && !isTaken ? [whyRefused(save.error)] : []}
    >
      <Controller
        control={control}
        name="categoryId"
        render={({ field, fieldState }) => (
          <Field
            label="Category"
            error={fieldState.error ? 'Choose a category' : isTaken && save.error?.message}
          >
            <CategoryPicker
              {...field}
              label="Category"
              offers={(category) => category.kind === 'expense'}
              aria-invalid={fieldState.invalid || isTaken}
            />
          </Field>
        )}
      />
      <Controller
        control={control}
        name="target"
        render={({ field, fieldState }) => (
          <Field
            label="Amount a month"
            hint={
              row &&
              row.usualTarget !== null &&
              `${formatMonth(month)} has an amount of its own. A new amount here replaces it.`
            }
            error={fieldState.error && 'Enter an amount'}
          >
            {(tied) => <MoneyInput signed={false} currency={currency} {...field} {...tied} />}
          </Field>
        )}
      />
      <Field
        label="Name"
        hint={
          row && row.startMonth < month
            ? `Leave it empty to use the name of the category. A new name alone holds from ${formatMonth(row.startMonth)} on.`
            : 'Leave it empty to use the name of the category.'
        }
        error={errors.name?.message}
      >
        {(tied) => <Input autoComplete="off" {...register('name')} {...tied} />}
      </Field>
      {!row && (
        <Field label="For">
          <SegmentedControl
            label="For"
            options={[
              { value: 'on', label: 'Every month' },
              { value: 'once', label: `${formatMonth(month)} only` },
            ]}
            value={once ? 'once' : 'on'}
            onChange={(next) => {
              setValue('once', next === 'once', { shouldDirty: true });
              if (next === 'once') setValue('rollover', false, { shouldDirty: true });
            }}
          />
        </Field>
      )}
      {!once && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <Switch
              id={switchId}
              aria-describedby={`${switchId}hint`}
              checked={rollover}
              onCheckedChange={(next) => setValue('rollover', next, { shouldDirty: true })}
            />
            <label htmlFor={switchId} className="font-medium">
              Roll over to the next month
            </label>
          </div>
          <p id={`${switchId}hint`} className="text-xs text-muted-foreground">
            What is left adds to the next month. What goes over shows there as already spent.
          </p>
        </div>
      )}
      {overBefore > 0 && isCutOff && (
        <p role="status" className="text-xs">
          The <Money amount={overBefore} currency={currency} /> that it was over before counts in no
          month once you save this.
        </p>
      )}
    </FormDialog>
  );
}

interface MonthValues {
  target: number | null;
  rolloverIn: number | null;
}

/** What is different for an item in one month. */
export function ItemMonthForm({
  row,
  nameOf,
  month,
  currency,
  ...dialog
}: PlanDialogProps & { row: VersionedRow; nameOf: (row: PlannedRow) => string }) {
  const name = nameOf(row);
  const { control, formState, handleSubmit } = useForm<MonthValues>({
    defaultValues: {
      target: row.target,
      rolloverIn: row.hasOwnRollover ? row.rolloverIn : null,
    },
  });
  const [direction, setDirection] = useState<Direction>('in');
  const { dirtyFields, isDirty } = formState;
  const save = usePlanChange(() => dialog.onOpenChange(false));
  const submit = handleSubmit((values) => {
    if (!dirtyFields.target && !dirtyFields.rolloverIn) return dialog.onOpenChange(false);
    save.mutate({
      ...{ kind: 'month', id: row.id, month },
      json: {
        version: row.version,
        ...(dirtyFields.target && { target: values.target }),
        ...(dirtyFields.rolloverIn && { rolloverIn: values.rolloverIn }),
      },
      done: `${name} is changed for ${formatMonth(month)}`,
      failed: `${name} is not changed`,
    });
  });
  return (
    <FormDialog
      {...dialog}
      title={`${name} in ${formatMonth(month)}`}
      description="The other months keep what they have."
      onSubmit={submit}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error ? [whyRefused(save.error)] : []}
    >
      <Controller
        control={control}
        name="target"
        render={({ field, fieldState }) => (
          <Field label="Amount for this month" hint="Leave it empty for the usual amount.">
            {(tied) => (
              <MoneyInput
                signed={false}
                currency={currency}
                {...field}
                {...tied}
                aria-invalid={fieldState.invalid}
              />
            )}
          </Field>
        )}
      />
      {row.rollover && (
        <Controller
          control={control}
          name="rolloverIn"
          render={({ field }) => (
            <Field
              label="Brought along from the month before"
              hint={
                direction === 'in'
                  ? 'In: there is this much more to spend. Leave it empty to work it out.'
                  : 'Out: this much is spent already. Leave it empty to work it out.'
              }
            >
              {(tied) => (
                <MoneyInput
                  currency={currency}
                  defaultDirection="in"
                  onDirectionChange={setDirection}
                  {...field}
                  {...tied}
                />
              )}
            </Field>
          )}
        />
      )}
    </FormDialog>
  );
}
