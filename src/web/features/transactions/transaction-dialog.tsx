import { zodResolver } from '@hookform/resolvers/zod';
import { type FormEvent, Fragment, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { today } from '@/shared/dates';
import { none } from '@/shared/filters';
import { type ExclusionField, exclusionFields } from '@/shared/lists';
import { type Currency, defaultCurrency } from '@/shared/money';
import type { PayeeRef } from '@/shared/reference';
import { type Transaction, type TransactionCreate, transactionCreate } from '@/shared/transactions';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { DatePicker } from '@/web/components/date-picker';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { useReference } from '@/web/lib/reference';
import { useCreateTag } from './create-tag';
import { Field } from './field';
import { useDeleteTransaction, useSaveTransaction } from './queries';

/** What the form holds. A field that has to be filled in is null until it is. */
interface Values
  extends Omit<Required<TransactionCreate>, 'date' | 'accountId' | 'amount' | 'reviewed' | 'flag'> {
  date: string | null;
  accountId: string | null;
  amount: number | null;
}

const valuesOf = (row?: Transaction): Values => ({
  date: row ? row.date : today(),
  accountId: row?.accountId ?? null,
  amount: row?.amount ?? null,
  payeeName: row?.payeeName ?? '',
  categoryId: row?.categoryId ?? null,
  tagIds: row?.tagIds ?? [],
  notes: row?.notes ?? '',
  status: row?.status ?? 'cleared',
  excludeFromPlan: row?.excludeFromPlan ?? false,
  excludeFromReports: row?.excludeFromReports ?? false,
});

/** The exclusions the owner or a rule chose, without those that only came with the category. */
const ownExclusions = (row?: Transaction): Record<ExclusionField, boolean> => {
  const isOwn = (field: ExclusionField) => !!row?.[field] && !row.derivedExclusions.includes(field);
  return {
    excludeFromPlan: isOwn('excludeFromPlan'),
    excludeFromReports: isOwn('excludeFromReports'),
  };
};

/**
 * The values that differ from those the form opened with. The server takes the exclusions as they
 * should end up, and a new category may change them, so they go along with it.
 */
function changesTo(row: Transaction, values: TransactionCreate): Partial<TransactionCreate> {
  const before: Record<string, unknown> = transactionCreate.parse(valuesOf(row));
  const isChanged = (key: string, value: unknown) =>
    JSON.stringify(value) !== JSON.stringify(before[key]);
  const hasNewCategory = isChanged('categoryId', values.categoryId);
  return Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) =>
        isChanged(key, value) ||
        (hasNewCategory && exclusionFields.includes(key as ExclusionField)),
    ),
  );
}

const exclusionLabels = {
  excludeFromPlan: 'Leave out of the plan',
  excludeFromReports: 'Leave out of reports',
} as const;

export interface TransactionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The transaction to edit. Without one the form adds a new one. */
  row?: Transaction;
  /** The account a new transaction starts with. */
  accountId?: string;
}

/**
 * Adds or edits a transaction. Give it another `key` each time it opens, so that it starts from the
 * transaction as it is then. `useTransactionEditor` does that.
 */
export function TransactionDialog({ open, onOpenChange, row, accountId }: TransactionDialogProps) {
  const reference = useReference().data;
  const createTag = useCreateTag();
  const save = useSaveTransaction(row?.id);
  const remove = useDeleteTransaction();
  const {
    control,
    formState,
    getValues,
    handleSubmit,
    register,
    reset,
    setFocus,
    setValue,
    watch,
  } = useForm<Values>({
    defaultValues: { ...valuesOf(row), ...(!row && accountId && { accountId }) },
    resolver: zodResolver(transactionCreate) as unknown as Resolver<Values>,
  });
  const own = useRef(ownExclusions(row));
  /** The category that was filled in because of the payee, and not chosen. */
  const suggested = useRef<string | null>(null);
  const addsAnother = useRef(false);

  const [formKey, setFormKey] = useState(0);
  useEffect(() => {
    if (formKey > 0) setFocus('payeeName');
  }, [formKey, setFocus]);

  const account = reference?.accounts.find(({ id }) => id === watch('accountId'));
  const currency = account?.currency ?? defaultCurrency;
  const isSplit = !!row && row.parts.length > 0;
  const link = [row, ...(row?.parts ?? [])].find((side) => side?.transfer)?.transfer;
  const other = reference?.accounts.find(({ id }) => id === link?.accountId)?.name;
  const isLinked = !!link;
  const isBusy = save.isPending || remove.isPending;

  function startAgain() {
    const { date, accountId } = getValues();
    reset({ ...valuesOf(), date, accountId });
    own.current = ownExclusions();
    suggested.current = null;
    // Fields made anew also forget text they could not read.
    setFormKey((key) => key + 1);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    // Read now, because checking the values takes a moment.
    const another = addsAnother.current;
    void handleSubmit((checked) => {
      // The resolver has turned the values of the form into those of the API.
      const values = checked as TransactionCreate;
      const json = row ? changesTo(row, values) : values;
      if (Object.keys(json).length === 0) return onOpenChange(false);
      save.mutate(json, {
        onSuccess: () => {
          if (!another) return onOpenChange(false);
          toast.success('The transaction is added');
          startAgain();
        },
      });
    })(event);
  }

  function submitAndStay(event: MouseEvent<HTMLButtonElement>) {
    addsAnother.current = true;
    event.currentTarget.form?.requestSubmit();
    addsAnother.current = false;
  }

  const isTransfer = (categoryId: string | null) =>
    reference?.categories.find(({ id }) => id === categoryId)?.kind === 'transfer';

  /** Shows the exclusions that the server will give the new category. */
  function changeCategory(categoryId: string | null) {
    const becomesTransfer = isTransfer(categoryId);
    if (becomesTransfer !== isTransfer(getValues('categoryId'))) {
      for (const field of exclusionFields) {
        setValue(field, own.current[field] || becomesTransfer, { shouldDirty: true });
      }
    }
    setValue('categoryId', categoryId, { shouldDirty: true });
  }

  function changePayee(name: string, payee: PayeeRef | null) {
    setValue('payeeName', name, { shouldDirty: true });
    const categoryId = getValues('categoryId');
    if (row || (categoryId !== null && categoryId !== suggested.current)) return;
    suggested.current = payee?.defaultCategoryId ?? null;
    if (categoryId !== suggested.current) changeCategory(suggested.current);
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      variant="sheet"
      title={row ? 'Edit transaction' : 'Add a transaction'}
      onSubmit={submit}
      submitLabel={row ? 'Save' : 'Add transaction'}
      pending={isBusy}
      dirty={formState.isDirty}
      errors={[save.error, remove.error].flatMap((error) => error?.message ?? [])}
      extraActions={
        row ? (
          <Button
            variant="destructive"
            disabled={isBusy}
            onClick={() => remove.mutate(row, { onSuccess: () => onOpenChange(false) })}
          >
            Delete
          </Button>
        ) : (
          <Button variant="ghost" disabled={isBusy} onClick={submitAndStay}>
            Save and add another
          </Button>
        )
      }
    >
      <Fragment key={formKey}>
        <Controller
          control={control}
          name="payeeName"
          render={({ field: { value, onChange: _, ...field }, fieldState }) => (
            <Field
              label="Payee"
              error={fieldState.error?.message}
              hint={row?.originalDescription && `From the bank: ${row.originalDescription}`}
            >
              {(props) => (
                <PayeeInput {...field} {...props} value={value ?? ''} onChange={changePayee} />
              )}
            </Field>
          )}
        />
        {isLinked && (
          <p className="rounded-lg bg-muted px-3 py-2 text-muted-foreground">
            This is linked to a transfer in {other ?? 'another account'}. Its date, amount and
            account stay as they are, so that both sides agree.
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="amount"
            render={({ field, fieldState }) => (
              <Field
                label="Amount"
                error={fieldState.error?.message}
                hint={isSplit && 'The sum of the parts below'}
              >
                {(props) => (
                  <MoneyInput
                    {...field}
                    {...props}
                    currency={currency}
                    readOnly={isSplit || isLinked}
                  />
                )}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="date"
            render={({ field, fieldState }) => (
              <Field label="Date" error={fieldState.error?.message}>
                {(props) => <DatePicker {...field} {...props} readOnly={isLinked} />}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="accountId"
            render={({ field, fieldState }) => (
              <Field label="Account" error={fieldState.error?.message}>
                <AccountPicker
                  {...field}
                  label="Account"
                  disabled={isLinked}
                  aria-invalid={fieldState.invalid}
                />
              </Field>
            )}
          />
          {!isSplit && (
            <Controller
              control={control}
              name="categoryId"
              render={({ field: { value, onChange: _, ...field } }) => (
                <Field label="Category">
                  <CategoryPicker
                    {...field}
                    label="Category"
                    allowNone
                    includeTransfers
                    value={value ?? none}
                    onChange={(id) => changeCategory(id === none ? null : id)}
                  />
                </Field>
              )}
            />
          )}
        </div>
        {isSplit && <Parts row={row} currency={currency} />}
        <Controller
          control={control}
          name="tagIds"
          render={({ field: { value, onChange } }) => (
            <Field label="Tags" hint={isSplit && 'These count for every part'}>
              <TagPicker label="Tags" value={value} onChange={onChange} onCreate={createTag} />
            </Field>
          )}
        />
        <Field label="Notes" error={formState.errors.notes?.message}>
          {(props) => <Textarea rows={2} {...register('notes')} {...props} />}
        </Field>
        <Controller
          control={control}
          name="status"
          render={({ field: { value, onChange } }) => (
            <Field label="Status">
              <SegmentedControl
                label="Status"
                options={[
                  { value: 'pending', label: 'Pending' },
                  { value: 'cleared', label: 'Cleared' },
                ]}
                value={value}
                onChange={onChange}
              />
            </Field>
          )}
        />
        <div className="space-y-1">
          {exclusionFields.map((name) => (
            <Controller
              key={name}
              control={control}
              name={name}
              render={({ field: { value, onChange } }) => (
                // biome-ignore lint/a11y/noLabelWithoutControl: the switch brings its own input
                <label className="flex min-h-9 items-center gap-3">
                  <Switch
                    aria-label={exclusionLabels[name]}
                    checked={value}
                    onCheckedChange={(checked) => {
                      own.current[name] = checked;
                      onChange(checked);
                    }}
                  />
                  {exclusionLabels[name]}
                </label>
              )}
            />
          ))}
        </div>
      </Fragment>
    </FormDialog>
  );
}

function Parts({ row, currency }: { row: Transaction; currency: Currency }) {
  const { data } = useReference();
  const nameOf = (categoryId: string | null) =>
    categoryId === null
      ? 'Uncategorised'
      : (data?.categories.find(({ id }) => id === categoryId)?.name ?? 'Unknown');
  return (
    <Field
      label="Parts"
      hint="The parts can be read here. Changing them comes with a later version."
    >
      <ul aria-label="Parts" className="divide-y rounded-lg border">
        {row.parts.map((part) => (
          <li key={part.id} className="flex items-baseline justify-between gap-3 px-3 py-2">
            <span className="min-w-0">
              <span className="block truncate">{nameOf(part.categoryId)}</span>
              {part.notes && (
                <span className="block truncate text-xs text-muted-foreground">{part.notes}</span>
              )}
            </span>
            <Money amount={part.amount} currency={currency} tone="direction" />
          </li>
        ))}
      </ul>
    </Field>
  );
}
