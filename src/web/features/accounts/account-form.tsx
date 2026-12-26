import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  type Account,
  type AccountCreate,
  type AccountType,
  type AccountUpdate,
  accountCreate,
  type CurrencyUse,
  currencyUse,
  kindOf,
  typesByKind,
} from '@/shared/accounts';
import { accountKinds } from '@/shared/lists';
import { currencies, defaultCurrency } from '@/shared/money';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { ApiError, api, send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { currencyLabels } from '@/web/lib/kind-labels';
import { useDefaultCurrency } from '@/web/lib/preferences';
import { today, useToday } from '@/web/lib/today';
import { FormFields } from './form-field';
import { isDebt, kindLabels, typeLabels } from './labels';
import { showSaved } from './queries';

/** The API takes less, but the form always has a value for every field. */
type Values = Required<AccountCreate>;

const valuesOf = (account?: Account, currency = defaultCurrency): Values => ({
  name: account?.name ?? '',
  type: account?.type ?? 'chequing',
  institution: account?.institution ?? '',
  currency: account?.currency ?? currency,
  creditLimit: account?.creditLimit ?? null,
  interestRateBps: account?.interestRateBps ?? null,
  openingBalance: account?.openingBalance ?? null,
  openingDate: account?.openingDate ?? today(),
});

/**
 * Only what the owner changed: the account may have newer values than the form started from. The
 * opening balance and its day go together.
 */
function changesOf(values: Values, dirty: Partial<Record<keyof Values, boolean>>): AccountUpdate {
  const { openingBalance, openingDate, ...rest } = values;
  const changes = Object.entries(rest).filter(([key]) => dirty[key as keyof Values]);
  const opens = dirty.openingBalance || (dirty.openingDate && openingBalance !== null);
  return {
    ...Object.fromEntries(changes),
    ...(dirty.type && !hasLimit(values.type) && { creditLimit: null }),
    ...(dirty.type && !hasInterest(values.type) && { interestRateBps: null }),
    ...(opens && { openingBalance, openingDate }),
  };
}

const hasLimit = (type: AccountType) => kindOf(type) === 'credit';
const hasInterest = (type: AccountType) => isDebt(type) || type === 'savings';

/** What another currency would change, when the server wants that confirmed first. */
const currencyUseIn = (error: Error | null): CurrencyUse | undefined =>
  error instanceof ApiError && error.code === 'currency_in_use'
    ? currencyUse.safeParse(error.details).data
    : undefined;

function describeCurrencyChange(use: CurrencyUse, currency: string) {
  const { transactions, transfers, inBin = 0, unequalTransfers = 0, reopened = 0 } = use;
  /** For example "2 linked transfers are" and the rest, or nothing for none. */
  const some = (count: number, one: string, many: string, rest: string) =>
    count > 0 && `${count.toLocaleString()} ${count === 1 ? one : many} ${rest}`;
  const which =
    inBin < transactions
      ? `${inBin.toLocaleString()} of them`
      : transactions === 1
        ? 'which is'
        : 'which are all';
  const binned = inBin > 0 ? `, ${which} in the bin,` : '';
  return [
    transactions === 1
      ? `Its only transaction${binned} keeps its figure and is then in ${currency}.`
      : `All ${transactions.toLocaleString()} of its transactions${binned} keep their figures and are then in ${currency}.`,
    'Nothing is converted.',
    some(
      transfers,
      'linked transfer is',
      'linked transfers are',
      'then between two currencies: a new amount on one side no longer changes the other.',
    ),
    some(
      unequalTransfers,
      'linked transfer is',
      'linked transfers are',
      'then in one currency, with two amounts that differ.',
    ),
    some(
      reopened,
      'payment of a recurring item no longer counts,',
      'payments of recurring items no longer count,',
      `as the currencies then differ, so ${reopened === 1 ? 'its date is' : 'their dates are'} open again.`,
    ),
  ]
    .filter(Boolean)
    .join(' ');
}

interface Saving {
  values: Values;
  another: boolean;
  currencyConfirmed?: true;
}

interface AccountFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
  /** The account to edit. Without one the form adds a new account. */
  account?: Account;
}

/** Give it another `key` each time it opens, so that it starts from the account as it is then. */
export function AccountFormDialog({ account, ...dialog }: AccountFormDialogProps) {
  const { onOpenChange } = dialog;
  const client = useQueryClient();
  const usual = useDefaultCurrency();
  const {
    control,
    formState,
    getValues,
    handleSubmit,
    reset,
    resetField,
    setError,
    setFocus,
    setValue,
    watch,
  } = useForm<Values>({
    defaultValues: valuesOf(account, usual),
    resolver: zodResolver(accountCreate) as Resolver<Values>,
  });
  const { dirtyFields, isDirty } = formState;
  const lastDay = useToday();
  const [type, currency] = watch(['type', 'currency']);
  const addsAnother = useRef(false);
  const [formKey, setFormKey] = useState(0);
  useEffect(() => {
    if (formKey > 0) setFocus('name');
  }, [formKey, setFocus]);
  // It may only be known once the form is open.
  const isOwnChoice = Boolean(account || dirtyFields.currency);
  useEffect(() => {
    if (!isOwnChoice) resetField('currency', { defaultValue: usual });
  }, [usual, isOwnChoice, resetField]);

  /** What to confirm before the currency changes. It stays while the question fades out. */
  const [question, setQuestion] = useState<{ use: CurrencyUse; saving: Saving }>();
  const [isAsking, setIsAsking] = useState(false);
  const save = useMutation({
    mutationFn: ({ values, currencyConfirmed }: Saving) => {
      if (!account) return send(api.accounts.$post({ json: values }));
      const json = { ...changesOf(values, dirtyFields), currencyConfirmed };
      return send(api.accounts[':accountId'].$patch({ param: { accountId: account.id }, json }));
    },
    onSuccess: (saved, { another }) => {
      // Whoever opens the form again finds the new values.
      if (account) showSaved(client, saved);
      void invalidate(client, 'accounts', 'reference');
      if (!another) return onOpenChange(false);
      toast.success(`${saved.name} is added`);
      reset(valuesOf(undefined, usual));
      setFormKey((key) => key + 1);
    },
    onError: (error, saving) => {
      const use = currencyUseIn(error);
      if (use) setQuestion({ use, saving });
      setIsAsking(use !== undefined);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    // Read now, because checking the values takes a moment.
    const another = addsAnother.current;
    return handleSubmit((values) => {
      if (account && !isDirty) return onOpenChange(false);
      const { openingBalance, openingDate } = dirtyFields;
      if (account && openingDate && !openingBalance && values.openingBalance === null) {
        const message = 'Enter the balance of this day';
        return setError('openingBalance', { message }, { shouldFocus: true });
      }
      // A field that no longer shows for the type keeps no value.
      const creditLimit = hasLimit(values.type) ? values.creditLimit : null;
      const interestRateBps = hasInterest(values.type) ? values.interestRateBps : null;
      save.mutate({ values: { ...values, creditLimit, interestRateBps }, another });
    })(event);
  }

  function changeType(next: AccountType) {
    const balance = getValues('openingBalance');
    // 500 typed for a new chequing account that turns out to be a card is 500 owed.
    // An amount whose direction the owner changed keeps it.
    const isUsual = balance !== null && balance < 0 === isDebt(type);
    if (!account && balance && isUsual && isDebt(next) !== isDebt(type)) {
      setValue('openingBalance', -balance);
    }
    setValue('type', next, { shouldDirty: true });
  }

  function saveAndAddAnother(event: MouseEvent<HTMLButtonElement>) {
    addsAnother.current = true;
    event.currentTarget.form?.requestSubmit();
    addsAnother.current = false;
  }

  return (
    <FormDialog
      {...dialog}
      title={account ? 'Edit account' : 'Add an account'}
      onSubmit={submit}
      submitLabel={account ? 'Save' : 'Add account'}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error && !currencyUseIn(save.error) ? [save.error.message] : []}
      extraActions={
        !account && (
          <Button variant="ghost" disabled={save.isPending} onClick={saveAndAddAnother}>
            Save and add another
          </Button>
        )
      }
    >
      <FormFields key={formKey} locked={save.isPending && !isAsking}>
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <Field label="Name" error={fieldState.error?.message}>
              {(props) => <Input autoComplete="off" {...field} {...props} />}
            </Field>
          )}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type">
            {({ id, ...props }) => (
              <Select
                items={typeLabels}
                value={type}
                onValueChange={(next) => next && changeType(next)}
              >
                <SelectTrigger id={id} className="w-full" {...props}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {accountKinds.map((kind) => (
                    <SelectGroup key={kind}>
                      <SelectLabel>{kindLabels[kind]}</SelectLabel>
                      {typesByKind[kind].map((option) => (
                        <SelectItem key={option} value={option}>
                          {typeLabels[option]}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Field
            label="Currency"
            hint={
              account &&
              currency !== account.currency &&
              'Amounts keep their figures. Nothing is converted.'
            }
          >
            {({ id, ...props }) => (
              <Select
                items={currencyLabels}
                value={currency}
                onValueChange={(next) => next && setValue('currency', next, { shouldDirty: true })}
              >
                <SelectTrigger id={id} className="w-full" {...props}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {currencies.map((option) => (
                    <SelectItem key={option} value={option}>
                      {currencyLabels[option]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </div>
        <Controller
          control={control}
          name="institution"
          render={({ field, fieldState }) => (
            <Field
              label="Institution"
              hint="The bank or lender, if you want to see it."
              error={fieldState.error?.message}
            >
              {(props) => (
                <Input autoComplete="off" {...field} value={field.value ?? ''} {...props} />
              )}
            </Field>
          )}
        />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="openingBalance"
            render={({ field, fieldState }) => (
              <Field
                label="Opening balance"
                hint={`${isDebt(type) ? 'Out is what you owed' : 'What it held'} when the day began. Empty counts from zero.`}
                error={fieldState.error?.message}
              >
                {(props) => (
                  <MoneyInput
                    // Made anew when it turns into a debt, because it starts out as money out then.
                    key={String(isDebt(type))}
                    currency={currency}
                    defaultDirection={isDebt(type) ? 'out' : 'in'}
                    {...field}
                    {...props}
                  />
                )}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="openingDate"
            render={({ field, fieldState }) => (
              <Field label="Opening day" error={fieldState.error?.message}>
                {(props) => <DatePicker max={lastDay} {...field} {...props} />}
              </Field>
            )}
          />
        </div>
        <div className="grid items-start gap-4 empty:hidden sm:grid-cols-2">
          {hasLimit(type) && (
            <Controller
              control={control}
              name="creditLimit"
              render={({ field, fieldState }) => (
                <Field label="Credit limit" error={fieldState.error?.message}>
                  {(props) => (
                    <MoneyInput signed={false} currency={currency} {...field} {...props} />
                  )}
                </Field>
              )}
            />
          )}
          {hasInterest(type) && (
            <Controller
              control={control}
              name="interestRateBps"
              render={({ field, fieldState }) => (
                <Field label="Interest rate, % a year" error={fieldState.error?.message}>
                  {/* Hundredths of a percent are read and shown just like cents. */}
                  {(props) => <MoneyInput signed={false} {...field} {...props} />}
                </Field>
              )}
            />
          )}
        </div>
      </FormFields>
      <ConfirmDialog
        open={dialog.open && isAsking}
        onOpenChange={setIsAsking}
        title={`Change the currency of ${account?.name}?`}
        description={
          question && describeCurrencyChange(question.use, question.saving.values.currency)
        }
        confirmLabel="Change currency"
        pending={save.isPending}
        onConfirm={() => question && save.mutate({ ...question.saving, currencyConfirmed: true })}
      />
    </FormDialog>
  );
}
