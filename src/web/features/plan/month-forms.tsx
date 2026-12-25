import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { type EstimateMode, estimateModes } from '@/shared/plan';
import { type MonthPlan, type SettingsUpdate, settingsUpdate } from '@/shared/plan-api';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { LabelledSelect } from '@/web/components/labelled-select';
import { Money } from '@/web/components/money';
import { MoneyInput } from '@/web/components/money-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { formatMonth } from '@/web/lib/date-text';
import type { PlanDialogProps } from './item-forms';
import { usePlanChange, whyRefused } from './queries';

type MonthFormProps = PlanDialogProps & { plan: MonthPlan };

/** An amount that takes the place of the income that was worked out. */
export function IncomeForm({ plan, month, currency, ...dialog }: MonthFormProps) {
  const { custom, calculated } = plan.income;
  const { control, formState, handleSubmit } = useForm<{ customIncome: number | null }>({
    defaultValues: { customIncome: custom },
  });
  const save = usePlanChange(() => dialog.onOpenChange(false));
  const submit = handleSubmit(({ customIncome }) => {
    if (customIncome === custom) return dialog.onOpenChange(false);
    save.mutate({
      ...{ kind: 'income', month, json: { currency, customIncome, version: plan.version } },
      done: `The income of ${formatMonth(month)} is changed`,
      failed: 'The income is not changed',
    });
  });
  return (
    <FormDialog
      {...dialog}
      title={`Income of ${formatMonth(month)}`}
      description="Plan with an amount of your own, in this month only."
      onSubmit={submit}
      pending={save.isPending}
      dirty={formState.isDirty}
      errors={save.error ? [whyRefused(save.error)] : []}
    >
      <Controller
        control={control}
        name="customIncome"
        render={({ field }) => (
          <Field
            label="Income to plan with"
            hint={
              <>
                Leave it empty to use <Money amount={calculated} currency={currency} />, which is
                what your records add up to.
              </>
            }
          >
            {(tied) => <MoneyInput signed={false} currency={currency} {...field} {...tied} />}
          </Field>
        )}
      />
    </FormDialog>
  );
}

const modeLabels: Record<EstimateMode, string> = {
  none: 'Nothing',
  custom: 'An amount',
  average: 'An average',
};
const monthCounts = Array.from({ length: 12 }, (_, index) => String(index + 1));
const buffers = ['0', '5', '10', '15', '20', '25', '30', '50'];

/** How the months to come estimate other spending. */
export function EstimateForm({ plan, month: _, currency, ...dialog }: MonthFormProps) {
  const { version, otherSpendingMode, otherSpendingAmount, averageMonths, bufferPercent } =
    plan.settings;
  const { control, formState, handleSubmit, setValue, watch } = useForm<SettingsUpdate>({
    defaultValues: {
      ...{ currency, version, otherSpendingMode, otherSpendingAmount },
      ...{ averageMonths, bufferPercent },
    },
    resolver: zodResolver(settingsUpdate) as Resolver<SettingsUpdate>,
  });
  const values = watch();
  const save = usePlanChange(() => dialog.onOpenChange(false));
  const submit = handleSubmit((json) => {
    if (!formState.isDirty) return dialog.onOpenChange(false);
    save.mutate({
      ...{ kind: 'settings', json, done: 'The estimate is changed' },
      failed: 'The estimate is not changed',
    });
  });
  const buffer = String(values.bufferPercent ?? 0);
  return (
    <FormDialog
      {...dialog}
      title="Other spending to expect"
      description="For every month to come. This month and earlier ones show what was really spent."
      onSubmit={submit}
      pending={save.isPending}
      dirty={formState.isDirty}
      errors={save.error ? [whyRefused(save.error)] : []}
    >
      <Field label="Expect">
        <SegmentedControl
          label="Expect"
          options={estimateModes.map((value) => ({ value, label: modeLabels[value] }))}
          value={values.otherSpendingMode}
          onChange={(next) => setValue('otherSpendingMode', next, { shouldDirty: true })}
        />
      </Field>
      {values.otherSpendingMode === 'custom' && (
        <Controller
          control={control}
          name="otherSpendingAmount"
          render={({ field, fieldState }) => (
            <Field label="Amount a month" error={fieldState.error && 'Enter an amount'}>
              {(tied) => <MoneyInput signed={false} currency={currency} {...field} {...tied} />}
            </Field>
          )}
        />
      )}
      {values.otherSpendingMode === 'average' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Average of the last"
            hint="Finished months only, as far as your records cover them in full."
          >
            <LabelledSelect
              label="Average of the last"
              value={String(values.averageMonths)}
              options={monthCounts.map((value) => ({
                value,
                label: value === '1' ? '1 month' : `${value} months`,
              }))}
              onChange={(next) => setValue('averageMonths', Number(next), { shouldDirty: true })}
              className="w-full"
            />
          </Field>
          <Field label="And on top" hint="Some room for what you did not see coming.">
            <LabelledSelect
              label="And on top"
              value={buffer}
              // One that was set in another way stays on offer.
              options={[...new Set([...buffers, buffer])].map((value) => ({
                value,
                label: value === '0' ? 'Nothing' : `${value} %`,
              }))}
              onChange={(next) =>
                setValue('bufferPercent', Number(next) || null, { shouldDirty: true })
              }
              className="w-full"
            />
          </Field>
        </div>
      )}
    </FormDialog>
  );
}
