import { zodResolver } from '@hookform/resolvers/zod';
import { type Control, Controller, type Resolver, useForm } from 'react-hook-form';
import { currencies } from '@/shared/money';
import {
  type FieldValue,
  type NoticeField,
  type NoticeKindSettings,
  settingsSchema,
} from '@/shared/notifications';
import { AccountPicker } from '@/web/components/account-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { SegmentedControl } from '@/web/components/segmented-control';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/web/components/ui/input-group';
import { useReference } from '@/web/lib/reference';
import { type TypedFieldProps, useTypedValue } from '@/web/lib/use-typed-value';
import { FormFields } from '../accounts/form-field';
import type { DialogProps } from '../records/changes';
import { useKindUpdate } from './queries';

/** By the name of the field. An amount or number is null while there is none to read. */
type Values = Record<string, FieldValue>;

/** The settings of a kind of notice. The fields come from the kind, so this knows none of them. */
export function KindForm({ kind, ...dialog }: DialogProps & { kind: NoticeKindSettings }) {
  const { fields } = kind;
  const { data } = useReference();
  const { control, formState, handleSubmit } = useForm<Values>({
    defaultValues: Object.fromEntries(
      Object.entries(kind.settings).map(([name, value]) => [
        name,
        // One that was deleted since cannot be chosen, and so cannot be taken out either.
        data && Array.isArray(value)
          ? value.filter((id) => data.accounts.some((account) => account.id === id))
          : value,
      ]),
    ),
    resolver: zodResolver(settingsSchema(fields)) as Resolver<Values>,
  });
  const { dirtyFields, isDirty } = formState;
  const save = useKindUpdate();

  const submit = handleSubmit((values) => {
    // Only what was changed here, because the rest may have been changed elsewhere.
    const settings = Object.fromEntries(
      Object.entries(values).filter(([name]) => dirtyFields[name]),
    );
    if (Object.keys(settings).length === 0) return dialog.onOpenChange(false);
    save.mutate(
      { kind: kind.id, json: { settings } },
      { onSuccess: () => dialog.onOpenChange(false) },
    );
  });

  return (
    <FormDialog
      {...dialog}
      title={kind.name}
      description="From when you save on, this is what you are told about."
      onSubmit={submit}
      pending={save.isPending}
      dirty={isDirty}
      errors={save.error ? [save.error.message] : []}
    >
      <FormFields locked={save.isPending}>
        {Object.entries(fields).map(([name, field]) => (
          <SettingField key={name} name={name} field={field} control={control} />
        ))}
      </FormFields>
    </FormDialog>
  );
}

type FieldOf<Type extends NoticeField['type']> = Extract<NoticeField, { type: Type }>;

interface SettingFieldProps<Kind extends NoticeField = NoticeField> {
  name: string;
  field: Kind;
  control: Control<Values>;
}

function SettingField({ field, ...rest }: SettingFieldProps) {
  switch (field.type) {
    case 'amounts':
      return <AmountFields field={field} {...rest} />;
    case 'number':
      return <NumberField field={field} {...rest} />;
    case 'accounts':
      return <AccountsField field={field} {...rest} />;
  }
}

function AmountFields({ name, field, control }: SettingFieldProps<FieldOf<'amounts'>>) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {currencies.map((currency) => (
        <Controller
          key={currency}
          control={control}
          name={`${name}.${currency}`}
          render={({ field: { value, ...input }, fieldState }) => (
            <Field label={`${field.label}, ${currency}`} error={fieldState.error?.message}>
              {(tied) => (
                <MoneyInput
                  {...tied}
                  {...input}
                  value={value as unknown as number | null}
                  currency={currency}
                  signed={false}
                />
              )}
            </Field>
          )}
        />
      ))}
      {field.hint && <p className="text-xs text-muted-foreground sm:col-span-2">{field.hint}</p>}
    </div>
  );
}

function NumberField({ name, field, control }: SettingFieldProps<FieldOf<'number'>>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field: { value, ...input }, fieldState }) => (
        <Field label={field.label} hint={field.hint} error={fieldState.error?.message}>
          {(tied) => (
            <NumberInput
              {...tied}
              {...input}
              value={value as number | null}
              unit={field.unit}
              hint={`Enter a whole number from ${field.min} to ${field.max}`}
            />
          )}
        </Field>
      )}
    />
  );
}

interface NumberInputProps extends TypedFieldProps {
  value: number | null;
  onChange: (value: number | null) => void;
  unit: string;
  hint: string;
}

function NumberInput({ value, onChange, unit, hint, ...props }: NumberInputProps) {
  const { input } = useTypedValue(
    { value, onChange, hint, format: String, parse: readWholeNumber },
    props,
  );
  return (
    <InputGroup>
      <InputGroupInput inputMode="numeric" autoComplete="off" {...input} />
      <InputGroupAddon align="inline-end">
        <InputGroupText>{unit}</InputGroupText>
      </InputGroupAddon>
    </InputGroup>
  );
}

const readWholeNumber = (text: string) =>
  /^\d{1,9}$/.test(text.trim()) ? Number(text.trim()) : null;

const scopes = [
  { value: 'all', label: 'All that hold money' },
  { value: 'some', label: 'Only some' },
] as const;

function AccountsField({ name, field, control }: SettingFieldProps<FieldOf<'accounts'>>) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field: { value, onChange, ref, onBlur }, fieldState }) => {
        const chosen = value as string[] | null;
        return (
          <Field label={field.label} hint={field.hint} error={fieldState.error?.message}>
            <div className="space-y-2">
              <SegmentedControl
                label={field.label}
                options={scopes}
                value={chosen === null ? 'all' : 'some'}
                onChange={(scope) => onChange(scope === 'all' ? null : [])}
              />
              {chosen && (
                <AccountPicker
                  multiple
                  label={field.label}
                  placeholder="Choose accounts"
                  ref={ref}
                  onBlur={onBlur}
                  aria-invalid={fieldState.invalid}
                  value={chosen}
                  onChange={onChange}
                  offers={({ kind }) => kind === 'cash'}
                />
              )}
            </div>
          </Field>
        );
      }}
    />
  );
}
