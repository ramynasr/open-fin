import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { type Currency, currencies } from '@/shared/money';
import { tidyName } from '@/shared/names';
import type { Reference } from '@/shared/reference';
import {
  averageMonths,
  mostItems,
  storedTrackerSettings,
  type Tracker,
  type TrackerSettings,
  type TrackerUpdate,
  trackerKinds,
  trackerSettings,
} from '@/shared/trackers';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { LabelledSelect } from '@/web/components/labelled-select';
import { MoneyInput } from '@/web/components/money-input';
import { PayeePicker } from '@/web/components/payee-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { TagPicker } from '@/web/components/tag-picker';
import { Input } from '@/web/components/ui/input';
import type { DialogProps } from '@/web/features/records/changes';
import { currencyNames } from '@/web/features/reports/report-search';
import { ApiError } from '@/web/lib/api';
import { useSaveTracker } from './queries';
import { existing, kindLabels } from './words';

const kindHints = {
  category: 'A category counts everything under it as well. Income and transfers are not offered.',
  payee: 'Counts what you spent there, less what came back.',
  tag: 'A line with several of these tags counts once.',
} as const;

const lostAccountsText =
  'The accounts it watched were deleted. Choose another account, or let it count all of them.';
const unreadableText = "This tracker's settings could not be read. Choose its accounts again.";

function valuesOf(tracker: Tracker | undefined, reference: Reference): TrackerSettings {
  // None left of its accounts is not the same as every account, which is null.
  if (tracker?.settings) return existing(tracker.settings, reference);
  return {
    name: tracker?.name ?? '',
    kind: 'category',
    itemIds: [],
    // Nobody knows whether one that cannot be read counted every account, so the form asks.
    accountIds: tracker ? [] : null,
    currency: reference.defaultCurrency,
    monthlyTarget: null,
    averageMonths: 6,
  };
}

interface TrackerFormProps extends DialogProps {
  /** The tracker to edit. Without one the form adds a new one. */
  tracker?: Tracker;
  reference: Reference;
  finalFocus?: () => HTMLElement | null;
}

/** Give it another `key` each time it opens. */
export function TrackerForm({ tracker, reference, ...dialog }: TrackerFormProps) {
  const [before] = useState(() => valuesOf(tracker, reference));
  const { control, formState, handleSubmit, register, setFocus, setValue, watch } =
    useForm<TrackerSettings>({
      defaultValues: before,
      resolver: (values, ...rest) => {
        // The parts of a deleted category can be more than anyone may choose, and may stay.
        const isAsBefore = values.itemIds.join() === before.itemIds.join();
        const schema = isAsBefore ? storedTrackerSettings : trackerSettings;
        return (zodResolver(schema) as Resolver<TrackerSettings>)(values, ...rest);
      },
    });
  /** Its accounts are gone or cannot be read, and the owner has not said what it is for now. */
  const [lostAccounts, setLostAccounts] = useState(before.accountIds?.length === 0);
  const { dirtyFields, errors, isDirty } = formState;
  const askForAccounts = tracker?.settings ? lostAccountsText : unreadableText;
  const [name, kind, currency] = watch(['name', 'kind', 'currency']);
  const save = useSaveTracker(tracker?.id, () => dialog.onOpenChange(false));
  const isTaken = save.error instanceof ApiError && save.error.code === 'name_taken';
  const isSent = tidyName(name) === tidyName(save.variables?.name ?? '');

  /** Only what the owner changed, or what was deleted since, which the form left out. */
  function changesOf(values: TrackerSettings): TrackerUpdate {
    if (!tracker?.settings) return values;
    const canDropGone = tracker.gone.items > 0 && values.itemIds.length <= mostItems;
    const isSent = {
      ...dirtyFields,
      itemIds: dirtyFields.itemIds || dirtyFields.kind || canDropGone,
      accountIds: dirtyFields.accountIds || tracker.gone.accounts > 0,
    };
    return Object.fromEntries(
      Object.entries(values).filter(([key]) => isSent[key as keyof TrackerSettings]),
    );
  }
  const submit = handleSubmit((values) => {
    const json = changesOf(values);
    if (Object.keys(json).length === 0) return dialog.onOpenChange(false);
    save.mutate({ json, name: values.name });
  });

  return (
    <FormDialog
      {...dialog}
      variant="sheet"
      title={tracker ? `Edit ${tracker.name}` : 'Add a tracker'}
      description="Follows what you spend on a few things, month by month."
      onSubmit={submit}
      submitLabel={tracker ? 'Save' : 'Add tracker'}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error && !isTaken ? [save.error.message] : []}
    >
      <Field
        label="Name"
        error={errors.name?.message ?? (isTaken && isSent && save.error?.message)}
      >
        {(tied) => <Input autoComplete="off" {...register('name')} {...tied} />}
      </Field>
      <Field label="Track by">
        <SegmentedControl
          label="Track by"
          options={trackerKinds.map((value) => ({ value, label: kindLabels[value] }))}
          value={kind}
          onChange={(next) => {
            setValue('kind', next, { shouldDirty: true });
            // The items of one kind are nothing to another.
            setValue('itemIds', [], { shouldDirty: true });
          }}
        />
      </Field>
      <Controller
        control={control}
        name="itemIds"
        render={({ field, fieldState }) => {
          const props = {
            ...field,
            label: kindLabels[kind],
            'aria-invalid': fieldState.invalid,
          };
          return (
            <Field
              label={kindLabels[kind]}
              hint={kindHints[kind]}
              error={fieldState.error?.message}
            >
              {kind === 'category' && (
                <CategoryPicker
                  {...props}
                  multiple
                  withDescendants
                  offers={(category) => category.kind === 'expense'}
                />
              )}
              {kind === 'payee' && <PayeePicker {...props} multiple />}
              {kind === 'tag' && <TagPicker {...props} placeholder="Choose" />}
            </Field>
          );
        }}
      />
      <Controller
        control={control}
        name="accountIds"
        render={({ field: { value, onChange, ...field }, fieldState }) => {
          const isLost = value?.length === 0;
          return (
            <Field
              label="Accounts"
              hint={!isLost && 'Choose none to count all of them.'}
              // At once, because nothing can be saved until this is answered.
              error={isLost ? askForAccounts : fieldState.error?.message}
            >
              <AccountPicker
                {...field}
                label="Accounts"
                multiple
                placeholder={isLost ? 'Choose an account' : 'All accounts'}
                value={value ?? []}
                onChange={(ids) => onChange(ids.length > 0 || lostAccounts ? ids : null)}
                aria-invalid={isLost || fieldState.invalid}
              />
              {isLost && (
                <EditButton
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setLostAccounts(false);
                    onChange(null);
                    // This button goes away, and the focus would go with it.
                    setFocus('accountIds');
                  }}
                >
                  Count all accounts
                </EditButton>
              )}
            </Field>
          );
        }}
      />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Controller
          control={control}
          name="monthlyTarget"
          render={({ field, fieldState }) => (
            <Field
              label="Monthly target"
              hint="Leave it empty to only watch."
              error={fieldState.error?.message}
            >
              {(tied) => <MoneyInput signed={false} currency={currency} {...field} {...tied} />}
            </Field>
          )}
        />
        <Field label="Currency" hint="What you spend in another one is left out.">
          <LabelledSelect
            label="Currency"
            value={currency}
            options={currencies.map((value: Currency) => ({ value, label: currencyNames[value] }))}
            onChange={(next) => setValue('currency', next, { shouldDirty: true })}
            className="w-full"
          />
        </Field>
      </div>
      <Controller
        control={control}
        name="averageMonths"
        render={({ field }) => (
          <Field
            label="Compare with the average of"
            hint="The last finished months, as far as your records cover them in full."
          >
            <SegmentedControl
              label="Compare with the average of"
              options={averageMonths.map((count) => ({
                value: String(count),
                label: `${count} months`,
              }))}
              value={String(field.value)}
              onChange={(count) => field.onChange(Number(count))}
            />
          </Field>
        )}
      />
    </FormDialog>
  );
}
