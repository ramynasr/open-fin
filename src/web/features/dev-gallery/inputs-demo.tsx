import { Fragment, type ReactNode, useEffect, useId, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { type DateRangeSpec, resolveRange } from '@/shared/dates';
import { DatePicker } from '@/web/components/date-picker';
import { DateRangePicker } from '@/web/components/date-range-picker';
import { LabelledSelect } from '@/web/components/labelled-select';
import { Money, PrivacyProvider } from '@/web/components/money';
import { MoneyInput } from '@/web/components/money-input';
import { MonthSwitcher } from '@/web/components/month-switcher';
import { Button } from '@/web/components/ui/button';
import { Label } from '@/web/components/ui/label';
import { Switch } from '@/web/components/ui/switch';
import { useToday } from '@/web/lib/today';

export function MoneyDemo() {
  const [isHidden, setIsHidden] = useState(false);
  const [amount, setAmount] = useState<number | null>(-4250);
  const [limit, setLimit] = useState<number | null>(500_000);
  const hideId = useId();
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex items-center gap-2">
          <Switch id={hideId} checked={isHidden} onCheckedChange={setIsHidden} />
          <Label htmlFor={hideId}>Hide amounts</Label>
        </div>
        <PrivacyProvider hidden={isHidden}>
          <dl className="grid grid-cols-[1fr_auto] gap-y-1.5 [&_dd]:text-right">
            <dt>Pay</dt>
            <dd>
              <Money amount={268_000} currency="CAD" tone="direction" sign="always" />
            </dd>
            <dt>Harbour Bakery</dt>
            <dd>
              <Money amount={-1450} currency="CAD" tone="direction" />
            </dd>
            <dt>US dollar savings</dt>
            <dd>
              <Money amount={1_204_567} currency="USD" />
            </dd>
            <dt>Card balance, rounded</dt>
            <dd>
              <Money amount={-83_219} currency="CAD" cents={false} />
            </dd>
          </dl>
        </PrivacyProvider>
      </div>
      <div className="grid content-start gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2">
        <Field label="Amount" stored={amount}>
          {(id) => <MoneyInput id={id} currency="CAD" value={amount} onChange={setAmount} />}
        </Field>
        <Field label="Credit limit" stored={limit}>
          {(id) => (
            <MoneyInput id={id} signed={false} currency="USD" value={limit} onChange={setLimit} />
          )}
        </Field>
        <Field label="Locked amount">
          {(id) => <MoneyInput id={id} disabled value={125_000} onChange={() => {}} />}
        </Field>
      </div>
    </div>
  );
}

export function DateDemo() {
  const [date, setDate] = useState<string | null>('2026-03-09');
  const [limited, setLimited] = useState<string | null>(null);
  const [month, setMonth] = useState('2025-12');
  const [range, setRange] = useState<DateRangeSpec | null>({
    kind: 'last-full',
    count: 1,
    unit: 'month',
  });
  const [fixed, setFixed] = useState<DateRangeSpec | null>({
    ...{ kind: 'fixed', from: '2026-01-01', to: '2026-01-31' },
  });
  const [compared, setCompared] = useState<'none' | 'prior' | 'last-year'>('prior');
  const today = useToday();
  const dates = range && resolveRange(range, today);
  return (
    <div className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Date" stored={date}>
        {(id) => <DatePicker id={id} value={date} onChange={setDate} />}
      </Field>
      <Field label="Date in spring 2026" stored={limited}>
        {(id) => (
          <DatePicker
            id={id}
            min="2026-03-20"
            max="2026-06-20"
            value={limited}
            onChange={setLimited}
          />
        )}
      </Field>
      <Field label="Locked date">
        {(id) => <DatePicker id={id} disabled value="2025-06-30" onChange={() => {}} />}
      </Field>
      <div className="space-y-1.5">
        <div>Month, Nov 2025 to Apr 2026</div>
        <MonthSwitcher value={month} onChange={setMonth} min="2025-11" max="2026-04" />
      </div>
      <div className="min-w-0 space-y-1.5">
        <div aria-hidden>Date range</div>
        <DateRangePicker label="Date range" value={range} onChange={setRange} />
        <output aria-label="Resolved range" className="block text-muted-foreground">
          {dates ? `${dates.from ?? 'the start'} to ${dates.to}` : 'every date'}
        </output>
      </div>
      <div className="min-w-0 space-y-1.5">
        <div aria-hidden>Two dates only</div>
        <DateRangePicker
          label="Two dates only"
          allowAny={false}
          onlyDates
          value={fixed}
          onChange={setFixed}
        />
      </div>
      <div className="min-w-0 space-y-1.5">
        <div aria-hidden>One choice of several</div>
        <LabelledSelect
          label="One choice of several"
          value={compared}
          options={[
            { value: 'none', label: 'Nothing' },
            { value: 'prior', label: 'Prior period' },
            { value: 'last-year', label: 'Same period last year' },
          ]}
          onChange={setCompared}
          className="w-full"
        />
      </div>
    </div>
  );
}

const emptyRecord = { amount: null as number | null, date: null as string | null };

/** The fields in a form, and how to empty one that stays open. */
export function FormDemo() {
  const { control, handleSubmit, reset, setFocus } = useForm({ defaultValues: emptyRecord });
  const [saved, setSaved] = useState('');
  const [formKey, setFormKey] = useState(0);
  const needed = { validate: (value: unknown) => value !== null };

  function startAgain() {
    reset(emptyRecord);
    // Fields made anew also forget text they could not read, which the form never heard of.
    setFormKey(formKey + 1);
  }
  // The field that had the focus is gone. Without this the keyboard starts at the top of the page.
  useEffect(() => {
    if (formKey > 0) setFocus('amount');
  }, [formKey, setFocus]);

  return (
    <form
      aria-label="Record"
      className="grid gap-4 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3"
      onSubmit={handleSubmit((record) => {
        setSaved(JSON.stringify(record));
        startAgain();
      })}
    >
      <Fragment key={formKey}>
        <Field label="Record amount">
          {(id) => (
            <Controller
              control={control}
              name="amount"
              rules={needed}
              render={({ field, fieldState }) => (
                <MoneyInput id={id} currency="CAD" {...field} aria-invalid={fieldState.invalid} />
              )}
            />
          )}
        </Field>
        <Field label="Record date">
          {(id) => (
            <Controller
              control={control}
              name="date"
              rules={needed}
              render={({ field, fieldState }) => (
                <DatePicker id={id} {...field} aria-invalid={fieldState.invalid} />
              )}
            />
          )}
        </Field>
      </Fragment>
      <div className="flex flex-wrap items-end gap-2">
        <Button type="submit">Save and add another</Button>
        <Button variant="outline" onClick={startAgain}>
          Start again
        </Button>
      </div>
      <output aria-label="Last saved" className="text-muted-foreground">
        {saved || 'nothing yet'}
      </output>
    </form>
  );
}

function Field(props: {
  label: string;
  /** Shown under the field: what a form would save. */
  stored?: string | number | null;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{props.label}</Label>
      {props.children(id)}
      {props.stored !== undefined && (
        <output htmlFor={id} aria-label={`${props.label} stored`} className="text-muted-foreground">
          {String(props.stored)}
        </output>
      )}
    </div>
  );
}
