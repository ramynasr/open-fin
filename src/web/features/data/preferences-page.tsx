import { useQuery } from '@tanstack/react-query';
import { type Preferences, type ThemeChoice, type WeekStart, weekStarts } from '@/shared/data';
import { currencies } from '@/shared/money';
import { type ControlProps, Field } from '@/web/components/field';
import { PageShell } from '@/web/components/page-shell';
import { SegmentedControl } from '@/web/components/segmented-control';
import { ErrorState, LoadingState } from '@/web/components/states';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/web/components/ui/select';
import { Switch } from '@/web/components/ui/switch';
import { currencyLabels } from '@/web/lib/kind-labels';
import { preferencesQuery, useSavePreferences } from '@/web/lib/preferences';

const weekStartLabels: Record<WeekStart, string> = {
  sunday: 'Sunday',
  monday: 'Monday',
  saturday: 'Saturday',
};
const themeOptions: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'Same as this device' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function PreferencesPage() {
  const { data, isError, error, refetch } = useQuery(preferencesQuery);
  return (
    <PageShell
      title="Preferences"
      description="Currency, dates and display. A change is saved at once, and counts on all your devices."
    >
      {data ? (
        <PreferencesForm preferences={data} />
      ) : isError ? (
        <ErrorState
          title="Your preferences could not load"
          description={error.message}
          onRetry={() => void refetch()}
        />
      ) : (
        <LoadingState label="Loading your preferences" />
      )}
    </PageShell>
  );
}

function PreferencesForm({ preferences }: { preferences: Preferences }) {
  const { mutate } = useSavePreferences();
  return (
    <div className="max-w-xl space-y-6 rounded-xl border bg-card p-4 sm:p-5">
      <Field
        label="Default currency"
        hint="For new accounts, and first where there are figures in several currencies. Nothing is converted."
      >
        {(control) => (
          <Choice
            control={control}
            value={preferences.currency}
            options={currencies}
            labels={currencyLabels}
            onChange={(currency) => mutate({ currency })}
          />
        )}
      </Field>
      <Field
        label="First day of the week"
        hint="On the Calendar page, and in every calendar where you pick a date."
      >
        {(control) => (
          <Choice
            control={control}
            value={preferences.weekStart}
            options={weekStarts}
            labels={weekStartLabels}
            onChange={(weekStart) => mutate({ weekStart })}
          />
        )}
      </Field>
      <Field label="Theme">
        <SegmentedControl
          label="Theme"
          options={themeOptions}
          value={preferences.theme}
          onChange={(theme) => mutate({ theme })}
        />
      </Field>
      <Field
        label="Hide amounts"
        hint="Shows dots in place of every amount, for when others can see your screen. Percentages, the shape of charts and what you typed in notes stay visible. Files you download always have the amounts."
      >
        {(control) => (
          <Switch
            {...control}
            checked={preferences.hideAmounts}
            onCheckedChange={(hideAmounts) => mutate({ hideAmounts })}
          />
        )}
      </Field>
    </div>
  );
}

interface ChoiceProps<T extends string> {
  control: ControlProps;
  value: T;
  options: readonly T[];
  labels: Record<T, string>;
  onChange: (value: T) => void;
}

function Choice<T extends string>({ control, value, options, labels, onChange }: ChoiceProps<T>) {
  return (
    <Select items={labels} value={value} onValueChange={(next) => next && onChange(next as T)}>
      <SelectTrigger {...control} className="w-full sm:w-72">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {labels[option]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
