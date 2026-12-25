import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, Fragment, type MouseEvent, useEffect, useRef, useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import {
  type Account,
  type AccountCreate,
  type AccountType,
  accountCreate,
  kindOf,
  typesByKind,
} from '@/shared/accounts';
import { today } from '@/shared/dates';
import { accountKinds } from '@/shared/lists';
import { type Currency, currencies, defaultCurrency } from '@/shared/money';
import { DatePicker } from '@/web/components/date-picker';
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
import { api, send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { FormField } from './form-field';
import { isDebt, kindLabels, typeLabels } from './labels';

/** The API takes less, but the form always has a value for every field. */
type Values = Required<AccountCreate>;

const currencyLabels: Record<Currency, string> = {
  CAD: 'Canadian dollar (CAD)',
  USD: 'US dollar (USD)',
};

const valuesOf = (account?: Account): Values => ({
  name: account?.name ?? '',
  type: account?.type ?? 'chequing',
  institution: account?.institution ?? '',
  currency: account?.currency ?? defaultCurrency,
  creditLimit: account?.creditLimit ?? null,
  interestRateBps: account?.interestRateBps ?? null,
  openingBalance: account?.openingBalance ?? null,
  openingDate: account?.openingDate ?? today(),
});

const hasLimit = (type: AccountType) => kindOf(type) === 'credit';
const hasInterest = (type: AccountType) => isDebt(type) || type === 'savings';

interface AccountFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The account to edit. Without one the form adds a new account. */
  account?: Account;
}

/** Give it another `key` each time it opens, so that it starts from the account as it is then. */
export function AccountFormDialog({ open, onOpenChange, account }: AccountFormDialogProps) {
  const client = useQueryClient();
  const { control, formState, getValues, handleSubmit, reset, setFocus, setValue, watch } =
    useForm<Values>({
      defaultValues: valuesOf(account),
      resolver: zodResolver(accountCreate) as Resolver<Values>,
    });
  const [type, currency] = watch(['type', 'currency']);
  const addsAnother = useRef(false);
  const [formKey, setFormKey] = useState(0);
  useEffect(() => {
    if (formKey > 0) setFocus('name');
  }, [formKey, setFocus]);

  const save = useMutation({
    mutationFn: ({ json }: { json: Values; another: boolean }) =>
      account
        ? send(api.accounts[':accountId'].$patch({ param: { accountId: account.id }, json }))
        : send(api.accounts.$post({ json })),
    onSuccess: ({ name }, { another }) => {
      void invalidate(client, 'accounts', 'reference');
      if (!another) return onOpenChange(false);
      toast.success(`${name} is added`);
      reset(valuesOf());
      setFormKey((key) => key + 1);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    // Read now, because checking the values takes a moment.
    const another = addsAnother.current;
    void handleSubmit((values) => {
      // A field that no longer shows for the type keeps no value.
      const creditLimit = hasLimit(values.type) ? values.creditLimit : null;
      const interestRateBps = hasInterest(values.type) ? values.interestRateBps : null;
      save.mutate({ json: { ...values, creditLimit, interestRateBps }, another });
    })(event);
  }

  function changeType(next: AccountType) {
    const balance = getValues('openingBalance');
    // 500 typed for a new chequing account that turns out to be a card is 500 owed.
    if (!account && balance && isDebt(next) !== isDebt(type)) setValue('openingBalance', -balance);
    setValue('type', next, { shouldDirty: true });
  }

  function saveAndAddAnother(event: MouseEvent<HTMLButtonElement>) {
    addsAnother.current = true;
    event.currentTarget.form?.requestSubmit();
    addsAnother.current = false;
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={account ? 'Edit account' : 'Add an account'}
      onSubmit={submit}
      submitLabel={account ? 'Save' : 'Add account'}
      pending={save.isPending}
      dirty={formState.isDirty}
      errors={save.error ? [save.error.message] : []}
      extraActions={
        !account && (
          <Button variant="ghost" disabled={save.isPending} onClick={saveAndAddAnother}>
            Save and add another
          </Button>
        )
      }
    >
      <Fragment key={formKey}>
        <Controller
          control={control}
          name="name"
          render={({ field, fieldState }) => (
            <FormField label="Name" error={fieldState.error?.message}>
              {(props) => <Input autoComplete="off" {...field} {...props} />}
            </FormField>
          )}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Type">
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
          </FormField>
          <FormField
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
          </FormField>
        </div>
        <Controller
          control={control}
          name="institution"
          render={({ field, fieldState }) => (
            <FormField
              label="Institution"
              hint="The bank or lender, if you want to see it."
              error={fieldState.error?.message}
            >
              {(props) => (
                <Input autoComplete="off" {...field} value={field.value ?? ''} {...props} />
              )}
            </FormField>
          )}
        />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="openingBalance"
            render={({ field, fieldState }) => (
              <FormField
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
              </FormField>
            )}
          />
          <Controller
            control={control}
            name="openingDate"
            render={({ field, fieldState }) => (
              <FormField label="Opening day" error={fieldState.error?.message}>
                {(props) => <DatePicker max={today()} {...field} {...props} />}
              </FormField>
            )}
          />
        </div>
        <div className="grid items-start gap-4 empty:hidden sm:grid-cols-2">
          {hasLimit(type) && (
            <Controller
              control={control}
              name="creditLimit"
              render={({ field, fieldState }) => (
                <FormField label="Credit limit" error={fieldState.error?.message}>
                  {(props) => (
                    <MoneyInput signed={false} currency={currency} {...field} {...props} />
                  )}
                </FormField>
              )}
            />
          )}
          {hasInterest(type) && (
            <Controller
              control={control}
              name="interestRateBps"
              render={({ field, fieldState }) => (
                <FormField label="Interest rate, % a year" error={fieldState.error?.message}>
                  {/* Hundredths of a percent are read and shown just like cents. */}
                  {(props) => <MoneyInput signed={false} {...field} {...props} />}
                </FormField>
              )}
            />
          )}
        </div>
      </Fragment>
    </FormDialog>
  );
}
