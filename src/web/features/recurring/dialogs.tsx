import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useRef, useState } from 'react';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { today } from '@/shared/dates';
import {
  type DetectedSeries,
  directionOf,
  type Occurrence,
  type OccurrenceUpdate,
  occurrencePayment,
  occurrenceUpdate,
  type Series,
} from '@/shared/recurring';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { Switch } from '@/web/components/ui/switch';
import { Textarea } from '@/web/components/ui/textarea';
import { formatDate } from '@/web/lib/date-text';
import { FormFields } from '../accounts/form-field';
import { menuId } from './labels';
import { LinkPaymentDialog } from './link-payment';
import { useChangeOccurrence, useDeleteSeries, useEndSeries, usePay, useSendOnce } from './queries';
import { SeriesForm } from './series-form';

export type Asked =
  | { name: 'add'; found?: DetectedSeries }
  | { name: 'edit' | 'end' | 'delete'; series: Series }
  | { name: 'pay' | 'link' | 'change'; occurrence: Occurrence };
export type Ask = (asked: Asked) => void;

interface Options {
  /** Takes the focus when what the dialog was about is no longer on the page. */
  restingPlace: () => HTMLElement | null;
  onDeleted?: () => Promise<void>;
}

/** What every dialog here takes. */
export interface DialogState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
}

/**
 * The dialogs of the pages about what repeats. A page draws them once, outside its table: a row can
 * be drawn anew or leave the list at any time, and would take a half-filled form with it.
 */
export function useRecurringDialogs({ restingPlace, onDeleted }: Options) {
  // Counts openings: the forms start anew each time.
  const [state, setState] = useState<{ asked: Asked; isOpen: boolean; count: number }>();
  /** The button to add something, which is another one once there is a first series. */
  const opener = useRef<Element>(null);
  const ask: Ask = useCallback((asked) => {
    opener.current = document.activeElement;
    setState((last) => ({ asked, isOpen: true, count: (last?.count ?? 0) + 1 }));
  }, []);

  const backToOpener = () =>
    opener.current instanceof HTMLElement && opener.current.isConnected
      ? opener.current
      : restingPlace();

  function draw({ asked, isOpen, count }: NonNullable<typeof state>) {
    const id = 'series' in asked ? asked.series.id : 'occurrence' in asked && asked.occurrence.id;
    const dialog = {
      open: isOpen,
      onOpenChange: (open: boolean) => setState({ asked, count, isOpen: open }),
      // Null is where it was before: in the table, or on the button of the menu that led here.
      ...(id && {
        finalFocus: () => (document.getElementById(menuId(id)) ? null : restingPlace()),
      }),
    };
    switch (asked.name) {
      case 'add':
        return <SeriesForm key={count} {...dialog} finalFocus={backToOpener} found={asked.found} />;
      case 'edit':
        return <SeriesForm key={count} {...dialog} series={asked.series} />;
      case 'end':
        return <EndDialog key={count} {...dialog} series={asked.series} />;
      case 'delete':
        return <DeleteDialog key={count} {...dialog} series={asked.series} onDeleted={onDeleted} />;
      case 'pay':
        return (
          <PayDialog
            key={count}
            {...dialog}
            occurrence={asked.occurrence}
            // The button that was pressed goes with that. In the table the row is the active one.
            focusOncePaid={restingPlace}
          />
        );
      case 'link':
        return <LinkPaymentDialog key={count} {...dialog} occurrence={asked.occurrence} />;
      case 'change':
        return <ChangeDialog key={count} {...dialog} occurrence={asked.occurrence} />;
    }
  }
  return { ask, dialogs: state && draw(state) };
}

function EndDialog({ series, ...dialog }: DialogState & { series: Series }) {
  const end = useSendOnce(useEndSeries(series));
  return (
    <ConfirmDialog
      {...dialog}
      title={`End ${series.name}?`}
      description="Nothing falls due after today any more. What was paid or is overdue stays, and you can take the end date out again by editing the series."
      confirmLabel="End series"
      pending={end.isSending}
      onConfirm={() => end.send(undefined, { onSettled: () => dialog.onOpenChange(false) })}
    />
  );
}

function DeleteDialog({
  series,
  onDeleted,
  ...dialog
}: DialogState & { series: Series; onDeleted?: () => Promise<void> }) {
  const remove = useSendOnce(useDeleteSeries(series, onDeleted));
  return (
    <ConfirmDialog
      {...dialog}
      title={`Delete ${series.name}?`}
      description="This removes the series with all of its dates for good. The transactions that paid it stay. To keep the history, end the series instead."
      confirmLabel="Delete series"
      destructive
      pending={remove.isSending}
      onConfirm={() => remove.send(undefined, { onSettled: () => dialog.onOpenChange(false) })}
    />
  );
}

type OccurrenceDialogProps = DialogState & { occurrence: Occurrence };

/** The size of an amount in a form, whose direction the kind of the series gives. */
interface Values {
  date: string | null;
  amount: number | null;
}

function PayDialog({
  occurrence,
  focusOncePaid,
  ...dialog
}: OccurrenceDialogProps & { focusOncePaid: () => HTMLElement | null }) {
  const isPaid = useRef(false);
  const { name, kind, currency, dueDate, expected } = occurrence;
  const pay = useSendOnce(usePay(occurrence));
  const check = zodResolver(occurrencePayment) as unknown as Resolver<Values>;
  const { control, formState, handleSubmit } = useForm<Values>({
    defaultValues: {
      date: occurrence.overdue ? dueDate : today(),
      amount: Math.abs(expected),
    },
    resolver: ({ date, amount }, ...rest) =>
      check({ date, amount: amount && amount * directionOf(kind) }, ...rest),
  });
  return (
    <FormDialog
      {...dialog}
      finalFocus={() => (isPaid.current ? focusOncePaid() : (dialog.finalFocus?.() ?? null))}
      title={`Mark ${name} as paid`}
      description={`Adds the transaction for what is due on ${formatDate(dueDate)}${kind === 'transfer' ? ', and the one in the account it goes to unless it is there already' : ''}. If your bank brings it in anyway, wait for it or link it instead.`}
      submitLabel="Mark as paid"
      onSubmit={handleSubmit((values) =>
        pay.send(values as { date: string; amount: number }, {
          onSuccess() {
            isPaid.current = true;
            dialog.onOpenChange(false);
          },
        }),
      )}
      pending={formState.isSubmitting || pay.isSending}
      dirty={formState.isDirty}
      errors={pay.error ? [pay.error.message] : []}
    >
      <FormFields locked={pay.isSending}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="amount"
            render={({ field, fieldState }) => (
              <Field label="Amount" error={fieldState.error && 'Enter an amount'}>
                {(props) => <MoneyInput {...field} {...props} signed={false} currency={currency} />}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="date"
            render={({ field, fieldState }) => (
              <Field label="Date" error={fieldState.error && 'Enter a date'}>
                {(props) => <DatePicker {...field} {...props} />}
              </Field>
            )}
          />
        </div>
      </FormFields>
    </FormDialog>
  );
}

interface ChangeValues extends Omit<Required<OccurrenceUpdate>, 'dueDate' | 'amount'> {
  dueDate: string | null;
  amount: number | null;
}

/** Changes one date of a series and leaves the others alone. */
function ChangeDialog({ occurrence, ...dialog }: OccurrenceDialogProps) {
  const { name, kind, currency, dueDate, scheduledDate, expected, excludeFromPlan, notes } =
    occurrence;
  const save = useSendOnce(useChangeOccurrence(occurrence));
  const check = zodResolver(occurrenceUpdate.required()) as unknown as Resolver<ChangeValues>;
  const { control, formState, handleSubmit, register } = useForm<ChangeValues>({
    defaultValues: { dueDate, amount: Math.abs(expected), excludeFromPlan, notes },
    resolver: ({ amount, ...values }, ...rest) =>
      check({ ...values, amount: amount && amount * directionOf(kind) }, ...rest),
  });
  const { dirtyFields, isDirty } = formState;
  return (
    <FormDialog
      {...dialog}
      title={`Change ${name} for one date`}
      description={`Only what is due on ${formatDate(dueDate)} changes. A later change of the series leaves it as you set it here.`}
      onSubmit={handleSubmit((values) => {
        const changes = Object.entries(values).filter(
          ([key]) => dirtyFields[key as keyof ChangeValues],
        );
        if (changes.length === 0) return dialog.onOpenChange(false);
        save.send(Object.fromEntries(changes), { onSuccess: () => dialog.onOpenChange(false) });
      })}
      pending={formState.isSubmitting || save.isSending}
      dirty={isDirty}
      errors={save.error ? [save.error.message] : []}
    >
      <FormFields locked={save.isSending}>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Controller
            control={control}
            name="amount"
            render={({ field, fieldState }) => (
              <Field
                label="Amount"
                hint="Empty takes the amount of the series"
                error={fieldState.error && 'Enter an amount'}
              >
                {(props) => <MoneyInput {...field} {...props} signed={false} currency={currency} />}
              </Field>
            )}
          />
          <Controller
            control={control}
            name="dueDate"
            render={({ field, fieldState }) => (
              <Field
                label="Due"
                hint={dueDate !== scheduledDate && `By the schedule ${formatDate(scheduledDate)}`}
                error={fieldState.error && 'Enter a date'}
              >
                {(props) => <DatePicker {...field} {...props} />}
              </Field>
            )}
          />
        </div>
        <Field label="Notes" error={formState.errors.notes?.message}>
          {(props) => <Textarea rows={2} {...register('notes')} {...props} />}
        </Field>
        <Controller
          control={control}
          name="excludeFromPlan"
          render={({ field: { value, onChange } }) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: the switch brings its own input
            <label className="flex min-h-9 items-center gap-3">
              <Switch
                aria-label="Leave out of the plan"
                checked={value ?? false}
                onCheckedChange={onChange}
              />
              Leave out of the plan
            </label>
          )}
        />
      </FormFields>
    </FormDialog>
  );
}
