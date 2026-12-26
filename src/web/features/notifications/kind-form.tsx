import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Control, Controller, type Resolver, useForm } from 'react-hook-form';
import { toast } from 'sonner';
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
import { ApiError } from '@/web/lib/api';
import { referenceQueryOptions } from '@/web/lib/reference';
import { useIsHere } from '@/web/lib/use-is-here';
import { type TypedFieldProps, useTypedValue } from '@/web/lib/use-typed-value';
import { FormFields } from '../accounts/form-field';
import type { DialogProps } from '../records/changes';
import { isOutdated, noticeSettingsQuery, useKindUpdate } from './queries';

/** By the name of the field. An amount or number is null while there is none to read. */
type Values = Record<string, FieldValue>;

/** One that was deleted since cannot be chosen, and so cannot be taken out either. */
const valuesOf = ({ settings, missingAccounts }: NoticeKindSettings): Values =>
  Object.fromEntries(
    Object.entries(settings).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.filter((id) => !missingAccounts.includes(id)) : value,
    ]),
  );

/** The settings of a kind of notice. The fields come from the kind, so this knows none of them. */
export function KindForm({ kind: opened, ...dialog }: DialogProps & { kind: NoticeKindSettings }) {
  /** What the values were made from, which goes along with a change. */
  const [kind, setKind] = useState(opened);
  const { fields } = kind;
  const client = useQueryClient();
  const { control, formState, getFieldState, getValues, handleSubmit, reset, setValue } =
    useForm<Values>({
      defaultValues: valuesOf(kind),
      resolver: zodResolver(settingsSchema(fields)) as Resolver<Values>,
    });
  // `getFieldState` knows only of what is read here.
  const { dirtyFields: _, isDirty } = formState;
  const isHere = useIsHere();
  const save = useKindUpdate(({ message }) => {
    // The form says it, unless the owner has left the page by now.
    if (!isHere()) toast.error(`The settings for “${kind.name}” were not saved. ${message}`);
  });
  /** Whether accounts were taken out of the form because they were deleted while it was open. */
  const [isTrimmed, setIsTrimmed] = useState(false);

  const submit = handleSubmit((values) => {
    // Only what was changed here, because the rest may have been changed elsewhere. Asked for now:
    // after an error, the form is drawn with the newest change only once that is checked.
    const settings = Object.fromEntries(
      Object.entries(values).filter(([name]) => getFieldState(name).isDirty),
    );
    if (Object.keys(settings).length === 0) return dialog.onOpenChange(false);
    setIsTrimmed(false);
    save.mutate(
      { kind: kind.id, json: { settings, version: kind.version } },
      { onSuccess: () => dialog.onOpenChange(false), onError: catchUp },
    );
  });

  async function catchUp(error: Error) {
    rebase(error);
    if (error instanceof ApiError && error.status === 400) await dropDeleted();
  }

  /** The list of accounts does not offer one that was deleted, so nobody could take it out. */
  async function dropDeleted() {
    const now = await client
      .fetchQuery({ ...referenceQueryOptions, staleTime: 0 })
      .catch(() => undefined);
    if (!now) return;
    const known = new Set(now.accounts.map(({ id }) => id));
    for (const [name, value] of Object.entries(getValues())) {
      if (!Array.isArray(value) || value.every((id) => known.has(id))) continue;
      const left = value.filter((id) => known.has(id));
      setValue(name, left, { shouldDirty: true });
      setIsTrimmed(true);
    }
  }

  /** After a change elsewhere: takes over what was saved there, and keeps what was changed here. */
  function rebase(error: Error) {
    // By now the settings were loaded again.
    const now = client.getQueryData(noticeSettingsQuery.queryKey);
    const saved = isOutdated(error) && now?.kinds.find(({ id }) => id === kind.id);
    if (!saved) return;
    setKind(saved);
    reset(valuesOf(saved), { keepDirtyValues: true });
  }
  const isRebased = isOutdated(save.error) && save.variables?.json.version !== kind.version;

  return (
    <FormDialog
      {...dialog}
      title={kind.name}
      description="What you change here holds as soon as you save it."
      onSubmit={submit}
      pending={save.isPending}
      dirty={isDirty}
      errors={
        save.error
          ? [
              isRebased
                ? 'These settings were changed somewhere else in the meantime. The form now has those changes, but what you changed here stays as you set it. Look it over, then save once more.'
                : isTrimmed
                  ? 'A chosen account was deleted in the meantime and is left out now. Save once more.'
                  : save.error.message,
            ]
          : []
      }
    >
      <FormFields locked={save.isPending}>
        {Object.entries(fields).map(([name, field]) => (
          <SettingField
            key={name}
            name={name}
            field={field}
            control={control}
            gone={countGone(kind, name)}
          />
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
  /** How many of the accounts that were chosen were deleted since. */
  gone: number;
}

const countGone = ({ settings, missingAccounts }: NoticeKindSettings, name: string) => {
  const value = settings[name];
  return Array.isArray(value) ? value.filter((id) => missingAccounts.includes(id)).length : 0;
};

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

export const unitOf = ({ unit, unitOfOne }: FieldOf<'number'>, value: number | null) =>
  value === 1 ? (unitOfOne ?? unit) : unit;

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
              unit={unitOf(field, value as number | null)}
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

function AccountsField({ name, field, control, gone }: SettingFieldProps<FieldOf<'accounts'>>) {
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
              {gone > 0 && (
                <p className="text-xs text-muted-foreground">
                  {gone === 1
                    ? 'A chosen account was deleted and is'
                    : `${gone} chosen accounts were deleted and are`}{' '}
                  no longer in this list.
                </p>
              )}
            </div>
          </Field>
        );
      }}
    />
  );
}
