import { zodResolver } from '@hookform/resolvers/zod';
import { type FormEvent, useRef } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { isoDate } from '@/shared/dates';
import { none } from '@/shared/filters';
import { type ExclusionField, exclusionFields } from '@/shared/lists';
import {
  type DetectedSeries,
  directionOf,
  type MatchMode,
  matchModes,
  type Series,
  type SeriesCreate,
  type SeriesKind,
  type SeriesUpdate,
  seriesCreate,
  seriesKinds,
} from '@/shared/recurring';
import { AccountPicker } from '@/web/components/account-picker';
import { CategoryPicker } from '@/web/components/category-picker';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { PayeeInput } from '@/web/components/payee-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import { Input } from '@/web/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { useReference } from '@/web/lib/reference';
import { today, useToday } from '@/web/lib/today';
import { FormFields } from '../accounts/form-field';
import { kindLabels, matchLabels } from './labels';
import { useSaveSeries } from './queries';
import { moveStart, type ScheduleDraft, toDraft, toSchedule } from './schedule-draft';
import { ScheduleFields, SchedulePreview } from './schedule-fields';

/** What the form holds. A field that has to be filled in is null until it is. */
interface Values {
  kind: SeriesKind;
  payeeName: string;
  /** Without a direction, which the kind gives. */
  amount: number | null;
  accountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  schedule: ScheduleDraft;
  startDate: string | null;
  endDate: string | null;
  /** It happens once and has an end all the same, so there is a field to take that out. */
  endsOnce: boolean;
  matchMode: MatchMode;
  /** Empty while the series goes by the name of its payee. */
  name: string;
  notes: string;
  excludeFromPlan: boolean;
  excludeFromReports: boolean;
}

const readable = (date: string | null) => isoDate.safeParse(date).data ?? null;

function valuesOf(series: Series | undefined): Values {
  if (!series) {
    const startDate = today();
    const monthly = { every: 'month', interval: 1, days: [Number(startDate.slice(8))] } as const;
    return {
      ...{ kind: 'bill', payeeName: '', amount: null, accountId: null, toAccountId: null },
      ...{ categoryId: null, startDate, endDate: null, matchMode: 'auto', name: '', notes: '' },
      ...{ excludeFromPlan: false, excludeFromReports: false, endsOnce: false },
      schedule: toDraft({ ...monthly, days: [...monthly.days] }, startDate),
    };
  }
  const { kind, accountId, toAccountId, categoryId, matchMode } = series;
  const [startDate, endDate] = [readable(series.startDate), readable(series.endDate)];
  const first = startDate ?? today();
  const { excludeFromPlan, excludeFromReports, payeeName, name } = series;
  return {
    ...{ kind, accountId, toAccountId, categoryId, startDate, endDate, matchMode },
    ...{ excludeFromPlan, excludeFromReports },
    payeeName: payeeName ?? '',
    amount: Math.abs(series.amount),
    endsOnce: series.schedule?.every === 'once' && endDate !== null,
    schedule: series.schedule
      ? toDraft(series.schedule, first)
      : // It has to be entered again, so nothing is filled in for it.
        { ...toDraft({ every: 'month', interval: 1, days: [1] }, first), days: null },
    name: name === payeeName ? '' : name,
    notes: series.notes ?? '',
  };
}

/** What was found in the payments, for the owner to check. */
function valuesOfFound(found: DetectedSeries): Values {
  const { kind, payeeName, amount, accountId, categoryId, schedule, startDate, matchMode } = found;
  const { excludeFromPlan, excludeFromReports } = found;
  return {
    ...valuesOf(undefined),
    ...{ kind, payeeName, accountId, categoryId, startDate, matchMode },
    ...{ excludeFromPlan, excludeFromReports },
    amount: Math.abs(amount),
    schedule: toDraft(schedule, startDate),
  };
}

const hasEnd = ({ schedule, endsOnce }: Pick<Values, 'schedule' | 'endsOnce'>) =>
  schedule.every !== 'once' || endsOnce;

const toRequest = ({ schedule, amount, endsOnce, ...values }: Values) => ({
  ...values,
  amount: amount && amount * directionOf(values.kind),
  schedule: toSchedule(schedule),
  // Without the field for it there is none.
  endDate: hasEnd({ schedule, endsOnce }) ? values.endDate : null,
});

/** Only what is different, so that a series is not made again because of a new note. */
function changesTo(series: Series, request: SeriesCreate): SeriesUpdate {
  // What could not be read is not in the form, so there is nothing to compare with.
  if (series.problem === 'schedule_unreadable') return request;
  const before = seriesCreate.safeParse(toRequest(valuesOf(series))).data;
  const isChanged = ([key, value]: [string, unknown]) =>
    JSON.stringify(value) !== JSON.stringify(before?.[key as keyof SeriesCreate]);
  return before ? Object.fromEntries(Object.entries(request).filter(isChanged)) : request;
}

const check = zodResolver(seriesCreate) as unknown as Resolver<Values>;
const resolver: Resolver<Values> = async (values, context, options) => {
  const request = toRequest(values);
  const result = await check(request as unknown as Values, context, options);
  const errors = {
    ...result.errors,
    ...(!request.schedule && {
      schedule: { type: 'custom', message: 'Check the number and the days' },
    }),
    ...(values.kind === 'transfer' &&
      !values.toAccountId && {
        toAccountId: { type: 'custom', message: 'Choose where the money goes' },
      }),
  };
  return Object.keys(errors).length > 0
    ? ({ values: {}, errors } as Awaited<ReturnType<Resolver<Values>>>)
    : result;
};

const exclusionLabels: Record<ExclusionField, string> = {
  excludeFromPlan: 'Leave out of the plan',
  excludeFromReports: 'Leave out of reports when marked as paid',
};

const kindOptions = seriesKinds.map((value) => ({ value, label: kindLabels[value][0] }));

export interface SeriesFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
  /** The series to edit. Without one the form adds a new one. */
  series?: Series;
  /** What a new one starts from. */
  found?: DetectedSeries;
}

/** Give it another `key` each time it opens, so that it starts from the series as it is then. */
export function SeriesForm({ series, found, ...dialog }: SeriesFormProps) {
  const reference = useReference().data;
  const currentDay = useToday();
  /** The category that was filled in because of the payee, and not chosen. */
  const suggested = useRef<string | null>(null);
  /** The schedule as it was before the first date was changed. */
  const beforeStart = useRef<ScheduleDraft>(null);
  const { control, formState, getValues, handleSubmit, register, setValue, watch } =
    useForm<Values>({
      defaultValues: found ? valuesOfFound(found) : valuesOf(series),
      resolver,
    });
  const { errors, isDirty, isSubmitted, isSubmitting } = formState;
  const name = series?.name ?? (getValues('name').trim() || getValues('payeeName').trim());
  const save = useSaveSeries(series?.id, name);
  const [kind, accountId, toAccountId, schedule, startDate, endDate, payeeName] = watch([
    ...([
      'kind',
      'accountId',
      'toAccountId',
      'schedule',
      'startDate',
      'endDate',
      'payeeName',
    ] as const),
  ]);
  const accountOf = (id: string | null) => reference?.accounts.find((each) => each.id === id);
  const currencyOf = (id: string | null) => accountOf(id)?.currency;
  const isTransfer = kind === 'transfer';
  const isClosed = (...ids: (string | null | undefined)[]) =>
    ids.some((id) => accountOf(id ?? null)?.closed);
  const isAnyClosed = isClosed(accountId, isTransfer ? toAccountId : null);
  // The server dismisses it then, and a date that is chosen in a later save changes nothing about that.
  const isLeftBehind =
    series?.schedule?.every === 'once' &&
    schedule.every === 'once' &&
    isClosed(series.accountId, series.toAccountId) &&
    !isAnyClosed &&
    startDate === series.startDate &&
    startDate < currentDay;
  const change = <Key extends keyof Values>(key: Key, value: Values[Key]) =>
    // The types of the library do not follow a key that is a parameter.
    setValue(key, value as never, { shouldDirty: true, shouldValidate: isSubmitted });

  function submit(event: FormEvent<HTMLFormElement>) {
    return handleSubmit((checked) => {
      const request = checked as unknown as SeriesCreate;
      const json = series ? changesTo(series, request) : request;
      if (Object.keys(json).length === 0) return dialog.onOpenChange(false);
      save.mutate(json, { onSuccess: () => dialog.onOpenChange(false) });
    })(event);
  }

  function changeKind(next: SeriesKind) {
    // A transfer has categories of its own.
    if ((next === 'transfer') !== isTransfer) {
      suggested.current = null;
      change('categoryId', null);
      change('toAccountId', null);
    }
    change('kind', next);
  }

  const showsEnd = hasEnd({ schedule, endsOnce: getValues('endsOnce') });
  const canBe = kindOptions.filter(
    (option) => !series || directionOf(option.value) === directionOf(series.kind),
  );

  return (
    <FormDialog
      {...dialog}
      variant="sheet"
      title={series ? `Edit ${series.name}` : 'Add something that repeats'}
      description={
        series
          ? 'This changes what is open from today on. Dates you changed by hand stay as they are.'
          : 'Matching transactions of the last 12 months are linked to it.'
      }
      onSubmit={submit}
      submitLabel={series ? 'Save' : 'Add'}
      pending={isSubmitting || save.isPending}
      dirty={isDirty}
      errors={save.error ? [save.error.message] : []}
    >
      <FormFields locked={save.isPending}>
        {canBe.length > 1 && (
          <Field label="Kind">
            <SegmentedControl label="Kind" options={canBe} value={kind} onChange={changeKind} />
          </Field>
        )}
        <Controller
          control={control}
          name="payeeName"
          render={({ field: { onChange: _, ...field } }) => (
            <Field
              label="Payee"
              hint="Transactions are matched by it"
              error={errors.payeeName?.message}
            >
              {(props) => (
                <PayeeInput
                  {...field}
                  {...props}
                  onChange={(name, payee) => {
                    change('payeeName', name);
                    const categoryId = getValues('categoryId');
                    if (series || isTransfer) return;
                    // One that was chosen stays. While a name is typed, others match on the way.
                    if (categoryId !== null && categoryId !== suggested.current) return;
                    // The category of a transfer is none that a bill or income can have.
                    const usual = reference?.categories.find(
                      ({ id }) => id === payee?.defaultCategoryId,
                    );
                    suggested.current = usual && usual.kind !== 'transfer' ? usual.id : null;
                    if (categoryId !== suggested.current) change('categoryId', suggested.current);
                  }}
                />
              )}
            </Field>
          )}
        />
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="amount"
            render={({ field }) => (
              <Field label="Amount" error={errors.amount && 'Enter an amount'}>
                {(props) => (
                  <MoneyInput
                    {...field}
                    {...props}
                    signed={false}
                    currency={
                      currencyOf(accountId) ?? series?.currency ?? reference?.defaultCurrency
                    }
                  />
                )}
              </Field>
            )}
          />
          <Field label="Matches">
            {({ id, ...props }) => (
              <Select
                items={matchLabels}
                value={watch('matchMode')}
                onValueChange={(mode) => mode && change('matchMode', mode)}
              >
                <SelectTrigger id={id} className="w-full" {...props}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger={false}>
                  {matchModes.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {matchLabels[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <Controller
            control={control}
            name="accountId"
            render={({ field, fieldState }) => {
              const label = isTransfer ? 'From account' : 'Account';
              return (
                <Field label={label} error={fieldState.error && 'Choose an account'}>
                  <AccountPicker
                    {...field}
                    label={label}
                    aria-invalid={fieldState.invalid}
                    // The amounts of what was paid stay in the currency they have.
                    offers={({ currency }) => !series || currency === series.currency}
                    onChange={(id) => {
                      // A transfer stays in one currency.
                      const other = currencyOf(getValues('toAccountId'));
                      if (other && other !== currencyOf(id)) change('toAccountId', null);
                      change('accountId', id);
                    }}
                  />
                </Field>
              );
            }}
          />
          {isTransfer && (
            <Controller
              control={control}
              name="toAccountId"
              render={({ field, fieldState }) => (
                <Field
                  label="To account"
                  hint="In the same currency"
                  error={fieldState.error?.message}
                >
                  <AccountPicker
                    {...field}
                    label="To account"
                    aria-invalid={fieldState.invalid}
                    offers={({ id, currency }) =>
                      id !== accountId && (!accountId || currency === currencyOf(accountId))
                    }
                  />
                </Field>
              )}
            />
          )}
          <Controller
            control={control}
            name="categoryId"
            render={({ field: { value, onChange: _, ...field } }) => (
              <Field label="Category" hint={isTransfer && !value && 'Left open, it is a transfer'}>
                <CategoryPicker
                  {...field}
                  label="Category"
                  allowNone={!isTransfer}
                  includeTransfers={isTransfer}
                  offers={(category) => (category.kind === 'transfer') === isTransfer}
                  value={value ?? (isTransfer ? null : none)}
                  onChange={(id) => {
                    suggested.current = null;
                    change('categoryId', id === none ? null : id);
                  }}
                />
              </Field>
            )}
          />
        </div>
        {/* The preview stays in view while what it describes is changed. Nothing hides under it. */}
        <div className="space-y-4 **:scroll-mt-32">
          <SchedulePreview
            draft={schedule}
            startDate={startDate}
            endDate={showsEnd ? endDate : null}
            today={currentDay}
            isClosed={isAnyClosed}
          />
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <Controller
              control={control}
              name="startDate"
              render={({ field }) => (
                <Field
                  label={schedule.every === 'once' ? 'Date' : 'First date'}
                  error={errors.startDate && 'Enter a date'}
                  hint={
                    isLeftBehind &&
                    'If it fell due while its account was closed, saving dismisses it. To have it due, choose its new date now.'
                  }
                >
                  {(props) => (
                    // biome-ignore lint/a11y/noStaticElementInteractions: only hears of the focus
                    <div
                      onFocus={({ currentTarget, relatedTarget }) => {
                        if (!currentTarget.contains(relatedTarget)) beforeStart.current = schedule;
                      }}
                    >
                      <DatePicker
                        {...field}
                        {...props}
                        onChange={(next) => {
                          // Not from the last key: half a date is one too, and what was chosen could
                          // look as if it followed that.
                          if (next) {
                            change('schedule', moveStart(beforeStart.current ?? schedule, next));
                          }
                          change('startDate', next);
                        }}
                      />
                    </div>
                  )}
                </Field>
              )}
            />
            {showsEnd && (
              <Controller
                control={control}
                name="endDate"
                render={({ field, fieldState }) => (
                  <Field
                    label="Ends"
                    hint={
                      schedule.every === 'once'
                        ? 'Empty lets it fall due'
                        : 'Empty goes on for good'
                    }
                    error={fieldState.error?.message}
                  >
                    {(props) => <DatePicker {...field} {...props} min={startDate ?? undefined} />}
                  </Field>
                )}
              />
            )}
          </div>
          <ScheduleFields
            value={schedule}
            onChange={(next) => change('schedule', next)}
            error={(errors.schedule as { message?: string } | undefined)?.message}
          />
        </div>
        <Field label="Name" hint="Empty takes the payee" error={errors.name?.message}>
          {(props) => (
            <Input
              autoComplete="off"
              placeholder={payeeName.trim()}
              {...register('name')}
              {...props}
            />
          )}
        </Field>
        <Field label="Notes" error={errors.notes?.message}>
          {(props) => <Textarea rows={2} {...register('notes')} {...props} />}
        </Field>
        <div className="space-y-1">
          {exclusionFields.map((name) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: the switch brings its own input
            <label key={name} className="flex min-h-9 tap-high items-center gap-3">
              <Switch
                aria-label={exclusionLabels[name]}
                checked={watch(name)}
                onCheckedChange={(checked) => change(name, checked)}
              />
              {exclusionLabels[name]}
            </label>
          ))}
          {(found?.excludeFromPlan || found?.excludeFromReports) && (
            <p className="text-xs text-muted-foreground">
              Its latest payment or that account is left out, so this starts left out too.
            </p>
          )}
        </div>
      </FormFields>
    </FormDialog>
  );
}
