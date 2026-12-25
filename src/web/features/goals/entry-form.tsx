import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import {
  type EntryCreate,
  type EntryUpdate,
  entryCreate,
  type Goal,
  type GoalEntry,
} from '@/shared/goals';
import { AccountPicker } from '@/web/components/account-picker';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { MoneyInput } from '@/web/components/money-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { api, send } from '@/web/lib/api';
import { today, useToday } from '@/web/lib/today';
import { accountsQuery } from '../accounts/queries';
import type { DialogState } from './goal-form';
import { kindTexts } from './goal-text';
import { useGoalChange } from './queries';
import { TransactionPicker } from './transaction-picker';

type Values = Omit<Required<EntryCreate>, 'accountId' | 'date' | 'amount'> & {
  accountId: string | null;
  date: string | null;
  amount: number | null;
};

interface EntryFormProps extends DialogState {
  goal: Goal;
  /** What a new entry does. */
  way: 'contribute' | 'withdraw';
  /** The entry to change. */
  entry?: GoalEntry;
}

/** What is still to come this month, to start from. */
function suggested({ thisMonth: { due, contributed }, left }: Goal): number | null {
  return Math.min(Math.max(0, due - contributed), left) || null;
}

function valuesOf({ goal, way, entry }: EntryFormProps): Values {
  if (entry) {
    const { kind, accountId, date, amount, notes, transactionId } = entry;
    // An opening entry stays one, and is not for the owner to give.
    const shown = kind === 'opening' ? 'contribute' : kind;
    return { kind: shown, accountId, date, amount, notes, transactionId };
  }
  const rest = { date: today(), notes: null, transactionId: null };
  if (way === 'contribute') {
    return { ...rest, kind: 'contribute', accountId: goal.accountId, amount: suggested(goal) };
  }
  const held = goal.accounts.find(({ setAside }) => setAside > 0);
  return { ...rest, kind: 'withdraw_spent', accountId: held?.accountId ?? null, amount: null };
}

/** Sets money aside for a goal, takes it out, or changes an entry. Give it a new `key` each time. */
export function EntryForm(props: EntryFormProps) {
  const { goal, way, entry, ...dialog } = props;
  const { control, formState, handleSubmit, watch } = useForm<Values, unknown, EntryCreate>({
    defaultValues: valuesOf(props),
    resolver: zodResolver(entryCreate) as unknown as Resolver<Values, unknown, EntryCreate>,
  });
  const { dirtyFields, isDirty } = formState;
  const lastDay = useToday();
  const [isAsking, setIsAsking] = useState(false);
  const close = () => dialog.onOpenChange(false);
  const save = useGoalChange(close);
  const remove = useGoalChange(close);
  const accountId = watch('accountId');
  const { data: list } = useQuery(accountsQuery(true));
  const account = list?.groups
    .flatMap(({ accounts }) => accounts)
    .find(({ id }) => id === accountId);
  const held = goal.accounts.find((used) => used.accountId === accountId)?.setAside ?? 0;
  const { currency, id: goalId } = goal;

  // What the server said was about what was sent before.
  const forget = () => {
    save.reset();
    remove.reset();
  };
  const submit = handleSubmit(({ kind, ...values }) => {
    remove.reset();
    if (!entry) {
      const json = { ...values, kind };
      return save.mutate(() =>
        send(api.goals[':goalId'].entries.$post({ param: { goalId }, json })),
      );
    }
    // Only what the owner changed: a link to a deleted transaction, for one, has to stay.
    const changes = Object.entries({ ...values, kind }).filter(
      ([key]) => dirtyFields[key as keyof Values],
    );
    if (changes.length === 0) return close();
    const json = Object.fromEntries(changes) as EntryUpdate;
    const param = { goalId, entryId: entry.id };
    save.mutate(() => send(api.goals[':goalId'].entries[':entryId'].$patch({ param, json })));
  }, forget);

  const isIn = way === 'contribute';
  const isPending = save.isPending || remove.isPending;
  return (
    <>
      <FormDialog
        {...dialog}
        title={
          entry
            ? `${kindTexts[entry.kind]}: ${goal.name}`
            : isIn
              ? `Contribute to ${goal.name}`
              : `Withdraw from ${goal.name}`
        }
        description={
          !entry &&
          (isIn
            ? 'Sets a part of an account aside. No money moves.'
            : 'Frees money that was set aside. No money moves.')
        }
        onSubmit={submit}
        submitLabel={entry ? 'Save' : isIn ? 'Set aside' : 'Withdraw'}
        pending={isPending}
        dirty={isDirty}
        errors={[save.error, remove.error].flatMap((error) => error?.message ?? [])}
        size="sm"
        extraActions={
          entry && (
            <Button variant="destructive" disabled={isPending} onClick={() => setIsAsking(true)}>
              Delete
            </Button>
          )
        }
      >
        {!isIn && (
          <Controller
            control={control}
            name="kind"
            render={({ field: { value, onChange } }) => (
              <Field
                label="What for"
                hint={
                  value === 'withdraw_spent'
                    ? 'It was spent on the goal, so it still counts as saved.'
                    : 'It no longer counts as saved.'
                }
              >
                <SegmentedControl
                  label="What for"
                  options={[
                    { value: 'withdraw_spent', label: 'The goal' },
                    { value: 'withdraw_released', label: 'Something else' },
                  ]}
                  value={value}
                  onChange={onChange}
                />
              </Field>
            )}
          />
        )}
        <Controller
          control={control}
          name="amount"
          render={({ field, fieldState }) => (
            <Field
              label="Amount"
              error={fieldState.error?.message}
              hint={
                entry?.kind === 'opening' && 'Saved before the goal began. It moves with its start.'
              }
            >
              {(props) => <MoneyInput signed={false} currency={currency} {...field} {...props} />}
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
              hint={
                isIn
                  ? account && (
                      <>
                        <Money amount={account.available} currency={currency} /> is not set aside
                        yet.
                      </>
                    )
                  : accountId && (
                      <>
                        <Money amount={held} currency={currency} /> is set aside there for this
                        goal.
                      </>
                    )
              }
            >
              <AccountPicker
                {...field}
                label="Account"
                aria-invalid={fieldState.invalid}
                includeHidden={!isIn}
                offers={({ id, kind, currency: other }) =>
                  isIn
                    ? kind === 'cash' && other === currency
                    : goal.accounts.some((used) => used.accountId === id && used.setAside > 0)
                }
              />
            </Field>
          )}
        />
        {entry?.kind !== 'opening' && (
          <Controller
            control={control}
            name="date"
            render={({ field, fieldState }) => (
              <Field label="Date" error={fieldState.error?.message}>
                {(props) => <DatePicker min={goal.startDate} max={lastDay} {...field} {...props} />}
              </Field>
            )}
          />
        )}
        <Controller
          control={control}
          name="transactionId"
          render={({ field }) => (
            <Field label="Goes with" hint="A transaction to remember it by, such as a transfer.">
              <TransactionPicker {...field} currency={currency} linked={entry?.transaction} />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="notes"
          render={({ field, fieldState }) => (
            <Field label="Notes" error={fieldState.error?.message}>
              {(props) => (
                <Input autoComplete="off" {...field} value={field.value ?? ''} {...props} />
              )}
            </Field>
          )}
        />
      </FormDialog>
      {entry && (
        <ConfirmDialog
          open={isAsking}
          onOpenChange={setIsAsking}
          title="Delete this entry?"
          description="What was saved and set aside is counted again without it."
          confirmLabel="Delete entry"
          destructive
          pending={remove.isPending}
          onConfirm={() => {
            save.reset();
            const param = { goalId, entryId: entry.id };
            remove.mutate(() => send(api.goals[':goalId'].entries[':entryId'].$delete({ param })), {
              onSettled: () => setIsAsking(false),
            });
          }}
        />
      )}
    </>
  );
}
