import { zodResolver } from '@hookform/resolvers/zod';
import { useRef } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { none } from '@/shared/filters';
import { type Refund, type RefundCreate, refundCreate } from '@/shared/refunds';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { Textarea } from '@/web/components/ui/textarea';
import { useReference } from '@/web/lib/reference';
import { today } from '@/web/lib/today';
import { FormFields } from '../accounts/form-field';
import type { DialogState } from './dialogs';
import { refundName, useSaveRefund, whyRefused } from './queries';

interface Values {
  payeeName: string;
  amount: number | null;
  accountId: string | null;
  expectedDate: string | null;
  categoryId: string | null;
  notes: string;
}

const valuesOf = (refund?: Refund): Values => ({
  payeeName: refund?.payeeName ?? '',
  amount: refund?.amount ?? null,
  accountId: refund?.accountId ?? null,
  expectedDate: refund?.expectedDate ?? today(),
  categoryId: refund?.categoryId ?? null,
  notes: refund?.notes ?? '',
});

/** Adds a refund that is expected, or changes one. Give it a new `key` each time. */
export function RefundForm({ refund, ...dialog }: DialogState & { refund?: Refund }) {
  const reference = useReference().data;
  /** The category that was filled in because of the payee, and not chosen. */
  const suggested = useRef<string | null>(null);
  const { control, formState, getValues, handleSubmit, setValue, watch } = useForm<
    Values,
    unknown,
    RefundCreate
  >({
    defaultValues: valuesOf(refund),
    resolver: zodResolver(refundCreate) as unknown as Resolver<Values, unknown, RefundCreate>,
  });
  const { dirtyFields, isDirty, isSubmitted } = formState;
  const save = useSaveRefund(refund);
  const currencyOf = (id: string | null) =>
    reference?.accounts.find((account) => account.id === id)?.currency;
  const currency = currencyOf(watch('accountId'));
  const change = <Key extends keyof Values>(key: Key, value: Values[Key]) =>
    // The types of the library do not follow a key that is a parameter.
    setValue(key, value as never, { shouldDirty: true, shouldValidate: isSubmitted });

  const submit = handleSubmit((values) => {
    const done = { onSuccess: () => dialog.onOpenChange(false) };
    if (!refund) return save.mutate(values, done);
    const changed = Object.entries(values).filter(
      ([key]) =>
        dirtyFields[key as keyof Values] ||
        // In another currency the same number is another amount.
        (key === 'amount' && currency !== refund.currency),
    );
    if (changed.length === 0) return dialog.onOpenChange(false);
    save.mutate(Object.fromEntries(changed), done);
  });

  return (
    <FormDialog
      {...dialog}
      variant="sheet"
      size="sm"
      title={refund ? `Edit the refund from ${refundName(refund)}` : 'Add a refund'}
      description={
        !refund &&
        'Money you wait for. It counts in the calendar until you link the transaction it came with.'
      }
      onSubmit={submit}
      submitLabel={refund ? 'Save' : 'Add'}
      pending={formState.isSubmitting || save.isPending}
      dirty={isDirty}
      errors={save.error ? [whyRefused(save.error)] : []}
    >
      <FormFields locked={save.isPending}>
        <Controller
          control={control}
          name="payeeName"
          render={({ field: { onChange: _, ...field }, fieldState }) => (
            <Field label="From" error={fieldState.error?.message}>
              {(props) => (
                <PayeeInput
                  {...field}
                  {...props}
                  onChange={(name, payee) => {
                    change('payeeName', name);
                    const chosen = getValues('categoryId');
                    // One that was chosen stays. While a name is typed, others match on the way.
                    if (refund || (chosen !== null && chosen !== suggested.current)) return;
                    const usual = reference?.categories.find(
                      ({ id, kind }) => id === payee?.defaultCategoryId && kind !== 'transfer',
                    );
                    suggested.current = usual?.id ?? null;
                    change('categoryId', suggested.current);
                  }}
                />
              )}
            </Field>
          )}
        />
        <Controller
          control={control}
          name="accountId"
          render={({ field: { onChange: _, ...field }, fieldState }) => (
            <Field label="Into" error={fieldState.error?.message}>
              <AccountPicker
                {...field}
                label="Into"
                aria-invalid={fieldState.invalid}
                onChange={(id) => {
                  const before = currencyOf(getValues('accountId'));
                  change('accountId', id);
                  // What was entered is in the other currency, and nobody knows what it is in this one.
                  if (before && before !== currencyOf(id)) change('amount', null);
                }}
              />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="amount"
          render={({ field, fieldState }) => (
            <Field
              label="Amount"
              error={
                field.value === null
                  ? fieldState.error && 'Enter an amount'
                  : fieldState.error?.message
              }
            >
              {(props) => (
                <MoneyInput
                  // Text that it could not read goes with the currency.
                  key={currency}
                  signed={false}
                  currency={currency}
                  {...field}
                  {...props}
                />
              )}
            </Field>
          )}
        />
        <Controller
          control={control}
          name="expectedDate"
          render={({ field, fieldState }) => (
            <Field
              label="Expected on"
              error={field.value ? fieldState.error?.message : fieldState.error && 'Choose a day'}
            >
              {(props) => <DatePicker {...field} {...props} />}
            </Field>
          )}
        />
        <Controller
          control={control}
          name="categoryId"
          render={({ field: { value, onChange: _, ...field } }) => (
            <Field
              label="Category"
              hint="Usually that of what you bought. It then counts less there."
            >
              <CategoryPicker
                {...field}
                label="Category"
                allowNone
                value={value ?? none}
                onChange={(id) => {
                  suggested.current = null;
                  change('categoryId', id === none ? null : id);
                }}
              />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="notes"
          render={({ field, fieldState }) => (
            <Field label="Notes" error={fieldState.error?.message}>
              {(props) => <Textarea rows={2} {...field} {...props} />}
            </Field>
          )}
        />
      </FormFields>
    </FormDialog>
  );
}
