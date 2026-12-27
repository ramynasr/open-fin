import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, RotateCw, Split } from 'lucide-react';
import { type FormEvent, Fragment, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Controller, type Resolver, type UseFormReturn, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { none } from '@/shared/filters';
import { type ExclusionField, exclusionFields, transactionFlags } from '@/shared/lists';
import type { PayeeRef } from '@/shared/reference';
import { restOf } from '@/shared/splits';
import {
  type Transaction,
  type TransactionCreate,
  type TransactionUpdate,
  type TransferLink,
  transactionCreate,
  transactionUpdate,
} from '@/shared/transactions';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { DatePicker } from '@/web/components/date-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { LabelledSelect } from '@/web/components/labelled-select';
import { type Direction, MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { TagPicker } from '@/web/components/tag-picker';
import { Button } from '@/web/components/ui/button';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { ApiError } from '@/web/lib/api';
import { recordsNow } from '@/web/lib/data-version';
import { useDefaultCurrency } from '@/web/lib/preferences';
import { useReference } from '@/web/lib/reference';
import { today } from '@/web/lib/today';
import { useIsHere } from '@/web/lib/use-is-here';
import { useOnePress } from '@/web/lib/use-one-press';
import { AttachmentsField } from '../attachments/attachments-field';
import { useCreateTag, useIsCreatingTag } from '../tags/api';
import { DeleteTransferDialog } from '../transfers/delete-dialog';
import { LinkedNote } from '../transfers/linked-note';
import { TransferFields, transferError } from '../transfers/transfer-fields';
import {
  type FormSide,
  fittingCategory,
  noTransfer,
  readTransfers,
  shownLines,
  type TransferValues,
} from '../transfers/transfer-values';
import { flagColours } from './cells';
import { nameOf, undoTime, useDeleteTransaction, useSaveTransaction } from './queries';
import { SplitEditor, type SplitForm } from './split-editor';
import {
  changedParts,
  emptyPart,
  ownExclusions,
  type PartValues,
  partValuesOf,
  sidesOfParts,
  stored,
  turnedAmounts,
} from './split-values';

/** What the form holds. A field that has to be filled in is null until it is. */
interface Values
  extends Omit<
    Required<TransactionCreate>,
    'date' | 'accountId' | 'amount' | 'reviewed' | 'parts' | 'transfer'
  > {
  date: string | null;
  accountId: string | null;
  amount: number | null;
  /** Empty unless it is split. */
  parts: PartValues[];
  /** The other side it gets, when it is not linked yet. */
  transfer: TransferValues;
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
  flag: row?.flag ?? null,
  excludeFromPlan: row?.excludeFromPlan ?? false,
  excludeFromReports: row?.excludeFromReports ?? false,
  parts: row?.parts.map(partValuesOf) ?? [],
  transfer: noTransfer,
});

/**
 * What the owner changed. It is compared before it is checked, so that a value from elsewhere that
 * the form would not take does not stop the others from being saved. The row may be older than what
 * is stored, so tags go as additions and removals, and exclusions only if they were changed here or
 * `crossesTransfer`: a category on the other side of that line would change them by itself.
 */
function changesTo(
  row: Transaction,
  { tagIds, parts: partValues, transfer: _, ...rest }: Values,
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

const flagOptions = [
  { value: none, label: 'No flag' },
  ...transactionFlags.map((value) => ({ value, label: flagColours[value][0] })),
];

const saveFirst = 'Save or cancel your changes first';

export interface TransactionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The transaction to edit. Without one the form adds a new one. */
  row?: Transaction;
  /** The account a new transaction starts with. */
  accountId?: string;
  /**
   * Opens a transaction as it is stored by now, in place of what is here. That takes a moment, so
   * `mayReplace` tells then whether this may still go: not while it is saved, nor when it was changed
   * since.
   */
  onOpen?: (id: string, mayReplace: () => boolean) => void;
  /** Where the focus goes on closing, for when the opener may be gone. Null: back to the opener. */
  finalFocus?: () => HTMLElement | null;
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
  finalFocus,
}: TransactionDialogProps) {
  const client = useQueryClient();
  const reference = useReference().data;
  const createTag = useCreateTag();
  const isHere = useIsHere();
  /** Says so in a message to an owner who has left the form, which would say it otherwise. */
  function tellIfGone(reason: string) {
    if (isHere()) return;
    const name = getValues('payeeName')?.trim() || (row ? nameOf(row) : 'The transaction');
    toast.error(`${name} is not saved. ${reason}`, { duration: undoTime });
  }
  const save = useSaveTransaction(row?.id, ({ message }) => tellIfGone(message));
  const remove = useDeleteTransaction();
  const removal = useOnePress();
  const isTransfer = (categoryId: string | null) =>
    reference?.categories.find(({ id }) => id === categoryId)?.kind === 'transfer';
  const crossesTransfer = (from: string | null, to: string | null) =>
    isTransfer(from) !== isTransfer(to);

  const form = useForm<Values>({
    defaultValues: { ...valuesOf(row), ...(!row && accountId && { accountId }) },
    resolver: (values, context, options) => {
      if (row) return checkUpdate(changesTo(row, values, isTransfer) as Values, context, options);
      const { parts: _, transfer: __, ...whole } = values;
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
    setError,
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
  /** Links that were taken away while this is open. `row` still has them. */
  const [unlinked, setUnlinked] = useState<string[]>([]);
  const [isDeleting, setDeleting] = useState(false);

  const usualCurrency = useDefaultCurrency();
  const chosenId = watch('accountId');
  const account = reference?.accounts.find(({ id }) => id === chosenId);
  // That of a transaction is known before the accounts are. A new one has none until one is chosen.
  const storedCurrency = row?.accountId === chosenId ? row?.currency : undefined;
  const currency = account?.currency ?? storedCurrency ?? usualCurrency;
  const isSplit = watch('parts').length > 0;
  // The button that was pressed to split it, or not to, is gone by then.
  const wasSplit = useRef(isSplit);
  useEffect(() => {
    if (wasSplit.current !== isSplit) setFocus(isSplit ? 'parts.0.categoryId' : 'categoryId');
    wasSplit.current = isSplit;
  }, [isSplit, setFocus]);
  const isMove = isTransfer(watch('categoryId'));
  // So is the one that made it a transfer.
  const startsTransfer = useRef(false);
  useEffect(() => {
    if (isMove && startsTransfer.current) setFocus('transfer');
    startsTransfer.current = false;
  }, [isMove, setFocus]);
  useEffect(() => {
    if (formKey > 0) setFocus('payeeName');
  }, [formKey, setFocus]);
  const linkOf = (side?: { transfer: TransferLink | null }) =>
    side?.transfer && !unlinked.includes(side.transfer.id) ? side.transfer : null;
  /** The other side of the transaction itself. Those of its parts are with the parts. */
  const link = linkOf(row);
  const links = [row, ...(row?.parts ?? [])].flatMap((side) => linkOf(side) ?? []);
  const isLinked = links.length > 0;
  /** A part would have to go with its whole split, so then there is nothing to ask. */
  const canDeleteAll = links.every(({ partId }) => partId === null);
  const leftInSplit =
    links.length === 1
      ? 'The other side is a part of a split, and stays.'
      : 'The other sides of its transfers stay.';
  const onUnlinked = ({ id }: TransferLink) => setUnlinked((ids) => [...ids, id]);
  const partLinkOf = (partId: string | null) => linkOf(row?.parts.find(({ id }) => id === partId));
  /** That of the whole, which the owner can choose before there is an amount. */
  const [direction, setDirection] = useState<Direction>((row?.amount ?? 0) > 0 ? 'in' : 'out');
  // It looks for the other sides of transfers before it saves, which can take a while as well.
  const isBusy = formState.isSubmitting || save.isPending || remove.isPending;
  /** It was changed elsewhere since this was opened, so saving the split would undo that. */
  const isOutdated = save.error instanceof ApiError && save.error.code === 'split_changed';
  // The question about deleting is about what is here, so that has to stay as well.
  const isFixed = useRef(false);
  useEffect(() => {
    isFixed.current = isBusy || isDeleting;
  }, [isBusy, isDeleting]);
  function openInstead(id: string) {
    const pressed = JSON.stringify(getValues());
    onOpen?.(id, () => {
      if (isFixed.current) return false;
      const isUnchanged = JSON.stringify(getValues()) === pressed;
      if (!isUnchanged) toast(saveFirst);
      return isUnchanged;
    });
  }
  const isCreatingTag = useIsCreatingTag();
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
    event.preventDefault();
    if (isBusy) return;
    // Looking for the other sides can take until others are restored, for which this is not meant.
    const records = recordsNow();
    const accounts = reference?.accounts ?? [];
    const pressed = JSON.stringify(getValues());
    const shown = shownLines(client, sidesOf(getValues()), accounts);
    return handleSubmit(async (checked) => {
      const values = getValues();
      const { amount, parts } = values;
      const partAmounts = parts.map((part) => part.amount);
      if (parts.length > 0 && restOf(amount ?? 0, partAmounts) !== 0) {
        setIsRefused(true);
        // Beside the line that says what is wrong, which may be out of view.
        return setFocus(`parts.${parts.length - 1}.amount`);
      }
      const json = checked as TransactionCreate | TransactionUpdate;
      try {
        const others = await readTransfers(client, sidesOf(values), { accounts, shown, records });
        if (JSON.stringify(getValues()) !== pressed) {
          // Saving what it was would lose the change, and nobody checked what it is now.
          toast.error(
            'This changed while it was being saved, so nothing is saved yet. Save again.',
          );
          return;
        }
        for (const [index, other] of others.entries()) {
          const isPart = parts.length > 0;
          if (typeof other === 'string') {
            const side = isPart ? parts[index]?.transfer : values.transfer;
            const account = accounts.find(({ id }) => id === side?.accountId)?.name;
            tellIfGone(
              other === 'check_line'
                ? `Its other side may be in ${account} already. Make the transfer again to check that.`
                : `The transfer needs the amount in ${account}.`,
            );
            return setError(isPart ? `parts.${index}.transfer` : 'transfer', transferError(other));
          }
          const target = isPart ? json.parts?.[index] : json;
          if (other && target) target.transfer = other;
        }
      } catch (error) {
        const { message } = error as Error;
        if (isHere()) toast.error(message);
        else tellIfGone(message);
        return;
      }
      if (Object.keys(json).length === 0) return onOpenChange(false);
      save.mutate(
        { json, records },
        {
          onSuccess: () => {
            if (!another) return onOpenChange(false);
            toast.success('The transaction is added');
            startAgain();
          },
        },
      );
    })(event);
  }

  /** The lines that can get another side: the whole or, in a split, each of its parts. */
  function sidesOf(values: Values): FormSide[] {
    if (values.parts.length > 0) return sidesOfParts(values);
    const { accountId, date, amount, categoryId, transfer } = values;
    const own = { lineId: row?.id ?? null, accountId, date, amount };
    return [{ own, value: isTransfer(categoryId) ? transfer : noTransfer }];
  }

  /** The other side of a transfer may go too, which only the owner knows. */
  function deleteRow(all: boolean) {
    if (!row) return;
    const alsoIds = all ? [...new Set(links.map(({ transactionId }) => transactionId))] : [];
    remove.mutate(
      { transaction: row, alsoIds, note: isLinked && !canDeleteAll ? leftInSplit : undefined },
      { onSuccess: () => onOpenChange(false), onSettled: () => setDeleting(false) },
    );
  }

  function openOther(transactionId: string) {
    if (formState.isDirty) toast(saveFirst);
    else openInstead(transactionId);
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
      setValue('transfer', noTransfer);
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

  function makeTransfer() {
    const system = reference?.categories.find(({ systemKey }) => systemKey === 'transfer');
    if (!system) return;
    changeCategory(system.id);
    startsTransfer.current = true;
  }

  function split() {
    const { categoryId, excludeFromPlan, excludeFromReports } = getValues();
    const first = {
      ...emptyPart(categoryId),
      // Those of a transfer go with its category. Any others stay with the whole.
      ...(isTransfer(categoryId) && { excludeFromPlan, excludeFromReports }),
      transfer: getValues('transfer'),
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
    setValue('transfer', first.transfer);
    // The owner may count this transfer, which `changeCategory` does not know.
    for (const field of exclusionFields) {
      own.current[field] ||= first.own[field];
      setValue(field, whole[field] || first[field], { shouldDirty: true });
    }
  }

  function changePayee(name: string, payee: PayeeRef | null) {
    setValue('payeeName', name, { shouldDirty: true });
    const categoryId = getValues('categoryId');
    // Whoever chose the other account wants a transfer, whatever filled in the category.
    if (row || isSplit || getValues('transfer').accountId) return;
    if (categoryId !== null && categoryId !== suggested.current) return;
    suggested.current = payee?.defaultCategoryId ?? null;
    if (categoryId !== suggested.current) changeCategory(suggested.current);
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      finalFocus={finalFocus}
      variant="sheet"
      title={row ? 'Edit transaction' : 'Add a transaction'}
      onSubmit={submit}
      submitLabel={row ? 'Save' : 'Add transaction'}
      // An edit made while it looks for the other sides is noticed, and stops the save.
      checking={formState.isSubmitting}
      pending={save.isPending || remove.isPending}
      submitDisabled={isCreatingTag}
      dirty={formState.isDirty}
      errors={[isOutdated ? null : save.error, remove.error].flatMap(
        (error) => error?.message ?? [],
      )}
      extraActions={
        row ? (
          <Button
            variant="destructive"
            disabled={isBusy}
            // It has the focus when it was pressed, and keeps it for when deleting fails.
            focusableWhenDisabled={isBusy}
            className="data-disabled:opacity-50"
            onClick={() =>
              isLinked && canDeleteAll ? setDeleting(true) : removal.press(() => deleteRow(false))
            }
          >
            Delete
          </Button>
        ) : (
          <Button
            variant="ghost"
            disabled={isBusy || isCreatingTag}
            focusableWhenDisabled={isBusy}
            className="data-disabled:opacity-50"
            onClick={submitAndStay}
          >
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
            <Button
              ref={reloadRef}
              variant="outline"
              size="sm"
              disabled={isBusy}
              onClick={() => openInstead(row.id)}
            >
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
        {link && row && (
          <LinkedNote
            link={link}
            accountId={row.accountId}
            onUnlinked={() => onUnlinked(link)}
            onOpenOther={openOther}
          />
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
                    readOnly={!!link?.partId && link.mirrorsAmount}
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
                {(props) => <DatePicker {...field} {...props} />}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="accountId"
            render={({ field, fieldState }) => (
              <Field
                label="Account"
                error={fieldState.error?.message}
                hint={isLinked && 'Unlink the transfer to change it'}
              >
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
        {!isSplit && !link && isMove && (
          <Controller
            control={control}
            name="transfer"
            render={({ field: { value, onChange, ref }, fieldState }) => (
              <TransferFields
                ref={ref}
                own={{
                  lineId: row?.id ?? null,
                  accountId: watch('accountId'),
                  date: watch('date'),
                  amount: watch('amount'),
                }}
                direction={direction}
                value={value}
                onChange={onChange}
                error={fieldState.error}
                onKindChange={(kind) => {
                  const current = getValues('categoryId');
                  const categoryId = fittingCategory(reference?.categories ?? [], current, kind);
                  setValue('categoryId', categoryId, { shouldDirty: true });
                }}
              />
            )}
          />
        )}
        {isSplit ? (
          <SplitEditor
            form={form as unknown as UseFormReturn<SplitForm>}
            currency={currency}
            direction={direction}
            linkOf={partLinkOf}
            onUnlinked={onUnlinked}
            onOpenOther={openOther}
            isRefused={isRefused}
            onRemoveSplit={removeSplit}
          />
        ) : (
          !link && (
            <div className="flex flex-wrap gap-2">
              <EditButton variant="outline" size="sm" onClick={split}>
                <Split aria-hidden />
                Split into parts
              </EditButton>
              {!isMove && (
                <EditButton variant="outline" size="sm" onClick={makeTransfer}>
                  <ArrowLeftRight aria-hidden />
                  {direction === 'in'
                    ? 'Transfer from another account'
                    : 'Transfer to another account'}
                </EditButton>
              )}
            </div>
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
        {row && <AttachmentsField transactionId={row.id} />}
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
        <Controller
          control={control}
          name="flag"
          render={({ field: { value, onChange } }) => (
            <Field label="Flag">
              <LabelledSelect
                label="Flag"
                options={flagOptions}
                value={value ?? none}
                onChange={(flag) => onChange(flag === none ? null : flag)}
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
                <label className="flex min-h-9 tap-high items-center gap-3">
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
      <DeleteTransferDialog
        open={isDeleting}
        onOpenChange={setDeleting}
        accountNames={links.map(
          (one) =>
            reference?.accounts.find(({ id }) => id === one.accountId)?.name ?? 'another account',
        )}
        pending={remove.isPending}
        onDelete={deleteRow}
      />
    </FormDialog>
  );
}
