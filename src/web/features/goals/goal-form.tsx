import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { periodOf } from '@/shared/dates';
import {
  type Goal,
  type GoalCreate,
  type GoalUpdate,
  goalCreate,
  goalEdit,
  monthlyShare,
} from '@/shared/goals';
import { AccountPicker } from '@/web/components/account-picker';
import { DatePicker } from '@/web/components/date-picker';
import { EditButton } from '@/web/components/edit-button';
import { Field } from '@/web/components/field';
import { FormDialog, type FormDialogProps } from '@/web/components/form-dialog';
import { Money } from '@/web/components/money';
import { MoneyInput } from '@/web/components/money-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { api, send } from '@/web/lib/api';
import { formatMonth } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { today, useToday } from '@/web/lib/today';
import { useGoalChange } from './queries';

export type DialogState = Pick<FormDialogProps, 'open' | 'onOpenChange' | 'finalFocus'>;

/** A field can be empty while it is filled in. */
type Values = { [K in keyof Omit<GoalCreate, 'opening'>]: GoalCreate[K] | null } & {
  includeInPlan: boolean;
  contributionMode: GoalCreate['contributionMode'];
  /** What is in the account for it already. */
  saved: number | null;
};

const valuesOf = (goal?: Goal): Values => ({
  name: goal?.name ?? '',
  targetAmount: goal?.targetAmount ?? null,
  startDate: goal?.startDate ?? today(),
  targetDate: goal?.targetDate ?? null,
  accountId: goal?.accountId ?? null,
  contributionMode: goal?.contributionMode ?? 'auto',
  monthlyAmount: goal?.monthlyAmount ?? null,
  includeInPlan: goal?.includeInPlan ?? true,
  notes: goal?.notes ?? '',
  saved: null,
});

const checkNew = zodResolver(goalCreate) as unknown as Resolver<Values, unknown, GoalCreate>;
const checkEdit = zodResolver(goalEdit) as unknown as typeof checkNew;

/** Without a goal it adds one. Give it another `key` each time it opens. */
export function GoalForm({ goal, ...dialog }: DialogState & { goal?: Goal }) {
  const { control, formState, handleSubmit, watch } = useForm<Values, unknown, GoalCreate>({
    defaultValues: valuesOf(goal),
    resolver: ({ saved, ...values }, context, options) => {
      if (goal) return checkEdit(values as Values, context, options);
      const opening = saved ? [{ accountId: values.accountId, amount: saved }] : [];
      return checkNew({ ...values, opening } as unknown as Values, context, options);
    },
  });
  const { dirtyFields, isDirty } = formState;
  const lastDay = useToday();
  const reference = useReference().data;
  const [accountId, mode] = watch(['accountId', 'contributionMode']);
  const currency =
    goal?.currency ?? reference?.accounts.find(({ id }) => id === accountId)?.currency;
  const save = useGoalChange(() => dialog.onOpenChange(false));

  const submit = handleSubmit((values) => {
    if (!goal) return save.mutate(() => send(api.goals.$post({ json: values })));
    // Only what the owner changed: the goal may have newer values than the form started from.
    const changes = Object.entries(values).filter(([key]) => dirtyFields[key as keyof Values]);
    if (changes.length === 0) return dialog.onOpenChange(false);
    const json = Object.fromEntries(changes) as GoalUpdate;
    save.mutate(() => send(api.goals[':goalId'].$patch({ param: { goalId: goal.id }, json })));
    // What the server said was about what was sent before.
  }, save.reset);

  return (
    <FormDialog
      {...dialog}
      title={goal ? 'Edit goal' : 'Add a goal'}
      onSubmit={submit}
      submitLabel={goal ? 'Save' : 'Add goal'}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error ? [save.error.message] : []}
    >
      <Controller
        control={control}
        name="name"
        render={({ field, fieldState }) => (
          <Field label="What for" error={fieldState.error?.message}>
            {(props) => (
              <Input autoComplete="off" {...field} value={field.value ?? ''} {...props} />
            )}
          </Field>
        )}
      />
      <Controller
        control={control}
        name="accountId"
        render={({ field, fieldState }) => (
          <Field
            label="Usual account"
            error={fieldState.error?.message}
            hint={
              goal && field.value === null
                ? 'None. You choose an account each time you contribute.'
                : 'The money stays there. You can set some aside in other accounts too.'
            }
          >
            <AccountPicker
              {...field}
              label="Usual account"
              aria-invalid={fieldState.invalid}
              offers={(account) =>
                account.kind === 'cash' && (!goal || account.currency === goal.currency)
              }
            />
            {goal && field.value !== null && (
              <EditButton
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => field.onChange(null)}
              >
                Use no usual account
              </EditButton>
            )}
          </Field>
        )}
      />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Controller
          control={control}
          name="targetAmount"
          render={({ field, fieldState }) => (
            <Field label="Target" error={fieldState.error?.message}>
              {(props) => <MoneyInput signed={false} currency={currency} {...field} {...props} />}
            </Field>
          )}
        />
        {!goal && (
          <Controller
            control={control}
            name="saved"
            render={({ field }) => (
              <Field label="Already saved" hint="What that account holds for it now, if anything.">
                {(props) => <MoneyInput signed={false} currency={currency} {...field} {...props} />}
              </Field>
            )}
          />
        )}
        <Controller
          control={control}
          name="startDate"
          render={({ field, fieldState }) => (
            <Field
              label="Start"
              error={fieldState.error?.message}
              hint={goal && 'What was already saved then counts from this day.'}
            >
              {(props) => <DatePicker max={lastDay} {...field} {...props} />}
            </Field>
          )}
        />
        <Controller
          control={control}
          name="targetDate"
          render={({ field, fieldState }) => (
            <Field
              label="Wanted by"
              error={fieldState.error?.message}
              hint="Leave it out if any day will do."
            >
              {(props) => <DatePicker {...field} {...props} />}
            </Field>
          )}
        />
      </div>
      <Controller
        control={control}
        name="contributionMode"
        render={({ field: { value, onChange } }) => (
          <Field
            label="Each month"
            hint={
              value === 'auto' &&
              currency && <Share values={watch()} goal={goal} currency={currency} />
            }
          >
            <SegmentedControl
              label="Each month"
              options={[
                { value: 'auto', label: 'Work it out from the date' },
                { value: 'manual', label: 'My own amount' },
              ]}
              value={value}
              onChange={onChange}
            />
          </Field>
        )}
      />
      {mode === 'manual' && (
        <Controller
          control={control}
          name="monthlyAmount"
          render={({ field, fieldState }) => (
            <Field label="Amount a month" error={fieldState.error?.message}>
              {(props) => <MoneyInput signed={false} currency={currency} {...field} {...props} />}
            </Field>
          )}
        />
      )}
      <Controller
        control={control}
        name="includeInPlan"
        render={({ field: { value, onChange, ref: _, ...field } }) => (
          <Field label="Count it in the plan" hint="Its amount a month is then spoken for.">
            {(props) => <Switch {...field} {...props} checked={value} onCheckedChange={onChange} />}
          </Field>
        )}
      />
      <Controller
        control={control}
        name="notes"
        render={({ field, fieldState }) => (
          <Field label="Notes" error={fieldState.error?.message}>
            {(props) => <Textarea rows={2} {...field} value={field.value ?? ''} {...props} />}
          </Field>
        )}
      />
    </FormDialog>
  );
}

interface ShareProps {
  values: Values;
  goal?: Goal;
  currency: Goal['currency'];
}

/** What the amount a month comes to with what is filled in so far. */
function Share({ values, goal, currency }: ShareProps) {
  const { targetAmount, targetDate, saved } = values;
  const month = periodOf(useToday(), 'month');
  if (!targetAmount || !targetDate || periodOf(targetDate, 'month') < month) return null;
  const before = goal ? goal.saved - goal.thisMonth.contributed : (saved ?? 0);
  // A goal that began earlier is told the same amount as one that starts now.
  const amount = monthlyShare(targetAmount - before, month, periodOf(targetDate, 'month'));
  return (
    <>
      <Money amount={amount} currency={currency} className="font-medium text-foreground" /> a month
      until {formatMonth(periodOf(targetDate, 'month'))}, this month included.
    </>
  );
}
