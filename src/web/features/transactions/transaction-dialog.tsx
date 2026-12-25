import { zodResolver } from '@hookform/resolvers/zod';
import { RotateCw, Split } from 'lucide-react';
import { type FormEvent, Fragment, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Controller, type Resolver, type UseFormReturn, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { today } from '@/shared/dates';
import { none } from '@/shared/filters';
import { type ExclusionField, exclusionFields } from '@/shared/lists';
import type { PayeeRef } from '@/shared/reference';
import { restOf } from '@/shared/splits';
import {
  type Transaction,
  type TransactionCreate,
  type TransactionUpdate,
  transactionCreate,
  transactionUpdate,
} from '@/shared/transactions';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { ApiError } from '@/web/lib/api';
import { useDefaultCurrency } from '@/web/lib/preferences';
import { useReference } from '@/web/lib/reference';
import { useCreateTag } from '../tags/api';
import { useDeleteTransaction, useSaveTransaction } from './queries';
import { SplitEditor, type SplitForm } from './split-editor';
import {
  changedParts,
  emptyPart,
  ownExclusions,
  type PartValues,
  partValuesOf,
  stored,
  turnedAmounts,
} from './split-values';

/** What the form holds. A field that has to be filled in is null until it is. */
interface Values
  extends Omit<
    Required<TransactionCreate>,
    'date' | 'accountId' | 'amount' | 'reviewed' | 'flag' | 'parts'
  > {
  date: string | null;
  accountId: string | null;
  amount: number | null;
  /** Empty unless it is split. */
  parts: PartValues[];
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
  parts: row?.parts.map(partValuesOf) ?? [],
});

/**
 * What the owner changed. It is compared before it is checked, so that a value from elsewhere that
 * the form would not take does not stop the others from being saved. The row may be older than what
 * is stored, so tags go as additions and removals, and exclusions only if they were changed here or
 * `crossesTransfer`: a category on the other side of that line would change them by itself.
 */
function changesTo(
  row: Transaction,
  { tagIds, parts: partValues, ...rest }: Values,
  isTransfer: (categoryId: string | null) => boolean,
) {
  const crossesTransfer = isTransfer(row.categoryId) !== isTransfer(rest.categoryId);
  const before = valuesOf(row);
  const isChanged = (key: keyof typeof rest) => {
    if (key === 'payeeName' || key === 'notes') return stored(rest[key]) !== stored(before[key]);
    if (crossesTransfer && exclusionFields.includes(key as ExclusionField)) return true;
    return rest[key] !== before[key];
  };
  const addTagIds = tagIds.filter((id) => !row.tagIds.includes(id));
  const removeTagIds = row.tagIds.filter((id) => !tagIds.includes(id));
  const parts = changedParts(row.parts, partValues, isTransfer);
  return {
    ...Object.fromEntries(
      Object.entries(rest).filter(([key]) => isChanged(key as keyof typeof rest)),
    ),
    ...(addTagIds.length > 0 && { addTagIds }),
    ...(removeTagIds.length > 0 && { removeTagIds }),
    ...(parts && {
      parts,
      amountBefore: row.amount,
      partsBefore: row.parts.map(({ id, amount }) => ({ id, amount })),
    }),
  };
}

// They turn the values of the form, or some of them, into those of the API.
const checkCreate = zodResolver(transactionCreate) as unknown as Resolver<Values>;
const checkUpdate = zodResolver(transactionUpdate) as unknown as Resolver<Values>;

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
  /** Opens a transaction as it is stored by now, in place of what is here. */
  onOpen?: (id: string) => void;
}

/**
 * Adds or edits a transaction. Give it another `key` each time it opens, so that it starts from the
 * transaction as it is then. `useTransactionEditor` does that.
 */
export function TransactionDialog({
  open,
  onOpenChange,
  row,
  accountId,
  onOpen,
}: TransactionDialogProps) {
  const reference = useReference().data;
  const createTag = useCreateTag();
  const save = useSaveTransaction(row?.id);
  const remove = useDeleteTransaction();
  const isTransfer = (categoryId: string | null) =>
    reference?.categories.find(({ id }) => id === categoryId)?.kind === 'transfer';
  const crossesTransfer = (from: string | null, to: string | null) =>
    isTransfer(from) !== isTransfer(to);

  const form = useForm<Values>({
    defaultValues: { ...valuesOf(row), ...(!row && accountId && { accountId }) },
    resolver: (values, context, options) => {
      if (row) return checkUpdate(changesTo(row, values, isTransfer) as Values, context, options);
      const { parts: _, ...whole } = values;
      const parts = changedParts([], values.parts, isTransfer);
      return checkCreate({ ...whole, ...(parts && { parts }) } as Values, context, options);
    },
  });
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
  } = form;
  const own = useRef(ownExclusions(row));
  /** The category that was filled in because of the payee, and not chosen. */
  const suggested = useRef<string | null>(null);
  const addsAnother = useRef(false);

  /** The owner tried to save while the parts did not add up. */
  const [isRefused, setIsRefused] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const usualCurrency = useDefaultCurrency();
  const account = reference?.accounts.find(({ id }) => id === watch('accountId'));
  const currency = account?.currency ?? usualCurrency;
  const isSplit = watch('parts').length > 0;
  // The button that was pressed to split it, or not to, is gone by then.
  const wasSplit = useRef(isSplit);
  useEffect(() => {
    if (wasSplit.current !== isSplit) setFocus(isSplit ? 'parts.0.categoryId' : 'categoryId');
    wasSplit.current = isSplit;
  }, [isSplit, setFocus]);
  useEffect(() => {
    if (formKey > 0) setFocus('payeeName');
  }, [formKey, setFocus]);
  const link = [row, ...(row?.parts ?? [])].find((side) => side?.transfer)?.transfer;
  const other = reference?.accounts.find(({ id }) => id === link?.accountId)?.name;
  const isLinked = !!link;
  /** The transaction itself and not a part of it is linked, so its amount is that of the transfer. */
  const isSide = !!row?.transfer;
  const partLinkOf = (partId: string | null) =>
    row?.parts.find(({ id }) => id === partId)?.transfer;
  /** That of the whole, which the owner can choose before there is an amount. */
  const [direction, setDirection] = useState<Direction>((row?.amount ?? 0) > 0 ? 'in' : 'out');
  const isBusy = save.isPending || remove.isPending;
  /** It was changed elsewhere since this was opened, so saving the split would undo that. */
  const isOutdated = save.error instanceof ApiError && save.error.code === 'split_changed';
  const reloadRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (isOutdated) reloadRef.current?.focus();
  }, [isOutdated]);
  const kept = new Set(watch('parts').map(({ partId }) => partId));
  const goneCount = row?.parts.filter(({ id }) => !kept.has(id)).length ?? 0;

  function startAgain() {
    const { date, accountId } = getValues();
    reset({ ...valuesOf(), date, accountId });
    own.current = ownExclusions();
    suggested.current = null;
    setIsRefused(false);
    // Fields made anew also forget text they could not read.
    setFormKey((key) => key + 1);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    // Read now, because checking the values takes a moment.
    const another = addsAnother.current;
    void handleSubmit((checked) => {
      const { amount, parts } = getValues();
      const partAmounts = parts.map((part) => part.amount);
      if (parts.length > 0 && restOf(amount ?? 0, partAmounts) !== 0) {
        setIsRefused(true);
        // Beside the line that says what is wrong, which may be out of view.
        return setFocus(`parts.${parts.length - 1}.amount`);
      }
      const json = checked as TransactionCreate | TransactionUpdate;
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

  /** Shows the exclusions that the server will give the new category. */
  function changeCategory(categoryId: string | null) {
    const becomesTransfer = isTransfer(categoryId);
    if (crossesTransfer(getValues('categoryId'), categoryId)) {
      for (const field of exclusionFields) {
        setValue(field, own.current[field] || becomesTransfer, { shouldDirty: true });
      }
    }
    setValue('categoryId', categoryId, { shouldDirty: true });
  }

  /** Parts that went the same way as the whole do so again when that turns. */
  function changeDirection(next: Direction) {
    if (next === direction) return;
    setDirection(next);
    const parts = getValues('parts');
    const isFixed = (index: number) => !!partLinkOf(parts[index]?.partId ?? null);
    for (const { index, amount } of turnedAmounts(parts, isFixed, next)) {
      setValue(`parts.${index}.amount`, amount, { shouldDirty: true });
    }
  }

  function split() {
    const { categoryId, excludeFromPlan, excludeFromReports } = getValues();
    const first = {
      ...emptyPart(categoryId),
      // Those of a transfer go with its category. Any others stay with the whole.
      ...(isTransfer(categoryId) && { excludeFromPlan, excludeFromReports }),
    };
    setValue('parts', [first, emptyPart()], { shouldDirty: true });
    changeCategory(null);
    setIsRefused(false);
  }

  /** The whole gets the category of the first part, which is the one it had before it was split. */
  function removeSplit() {
    const { parts, ...whole } = getValues();
    const [first] = parts;
    setValue('parts', [], { shouldDirty: true });
    changeCategory(first?.categoryId ?? null);
    if (!first || !isTransfer(first.categoryId)) return;
    // The owner may count this transfer, which `changeCategory` does not know.
    for (const field of exclusionFields) {
      own.current[field] ||= first.own[field];
      setValue(field, whole[field] || first[field], { shouldDirty: true });
    }
  }

  function changePayee(name: string, payee: PayeeRef | null) {
    setValue('payeeName', name, { shouldDirty: true });
    const categoryId = getValues('categoryId');
    if (row || isSplit || (categoryId !== null && categoryId !== suggested.current)) return;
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
      errors={[isOutdated ? null : save.error, remove.error].flatMap(
        (error) => error?.message ?? [],
      )}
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
      {isOutdated && row && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-destructive/50 px-3 py-2.5 text-destructive"
        >
          <p>
            This transaction was changed elsewhere since you opened it, so nothing was saved. Load
            it again to see it as it is now. What you changed here will be lost.
          </p>
          {onOpen && (
            <Button ref={reloadRef} variant="outline" size="sm" onClick={() => onOpen(row.id)}>
              <RotateCw aria-hidden /> Load it again
            </Button>
          )}
        </div>
      )}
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
            {isSide ? 'This is' : 'A part of this is'} linked to a transfer in{' '}
            {other ?? 'another account'}. {isSide ? 'Its date, amount' : 'The date'} and account
            stay as they are, so that both sides agree.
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
                hint={isSplit && 'What the parts below add up to'}
              >
                {(props) => (
                  <MoneyInput
                    {...field}
                    {...props}
                    currency={currency}
                    readOnly={isSide}
                    onDirectionChange={changeDirection}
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
        {isSplit ? (
          <SplitEditor
            form={form as unknown as UseFormReturn<SplitForm>}
            currency={currency}
            direction={direction}
            linkOf={partLinkOf}
            isRefused={isRefused}
            onRemoveSplit={removeSplit}
          />
        ) : (
          !isSide && (
            <Button variant="outline" size="sm" onClick={split}>
              <Split aria-hidden />
              Split into parts
            </Button>
          )
        )}
        {goneCount > 0 && (
          <p role="status" className="text-muted-foreground">
            Saving deletes{' '}
            {goneCount === 1
              ? '1 part for good, with its'
              : `${goneCount} parts for good, with their`}{' '}
            notes, tags and exclusions.
          </p>
        )}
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
