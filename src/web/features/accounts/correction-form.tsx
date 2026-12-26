import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, type Resolver, useForm } from 'react-hook-form';
import { type Account, type CorrectionCreate, correctionCreate } from '@/shared/accounts';
import { DatePicker } from '@/web/components/date-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { MoneyInput } from '@/web/components/money-input';
import { api, send } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { useToday } from '@/web/lib/today';
import { FormFields } from './form-field';
import { isDebt } from './labels';

type Values = { [K in keyof CorrectionCreate]: CorrectionCreate[K] | null };

interface CorrectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: () => HTMLElement | null;
  account: Account;
}

/** Sets what an account held at the end of a day. Give it another `key` each time it opens. */
export function CorrectionDialog({ account, ...dialog }: CorrectionDialogProps) {
  const client = useQueryClient();
  const lastDay = useToday();
  const { control, formState, handleSubmit } = useForm<Values, unknown, CorrectionCreate>({
    defaultValues: { balance: null, date: lastDay },
    resolver: zodResolver(correctionCreate) as Resolver<Values, unknown, CorrectionCreate>,
  });
  const save = useMutation({
    mutationFn: (json: CorrectionCreate) =>
      send(
        api.accounts[':accountId'].corrections.$post({ param: { accountId: account.id }, json }),
      ),
    onSuccess: () => {
      void invalidate(client, 'accounts');
      dialog.onOpenChange(false);
    },
  });
  return (
    <FormDialog
      {...dialog}
      title="Correct the balance"
      description={`Use this when ${account.name} shows another balance than your bank does.`}
      onSubmit={handleSubmit((values) => save.mutate(values))}
      submitLabel="Save correction"
      pending={save.isPending}
      dirty={formState.isDirty}
      errors={save.error ? [save.error.message] : []}
      size="sm"
    >
      <FormFields locked={save.isPending}>
        <Controller
          control={control}
          name="balance"
          render={({ field, fieldState }) => (
            <Field label="Right balance" error={fieldState.error && 'Enter the balance'}>
              {(props) => (
                <MoneyInput
                  // The button for the direction comes first and would get the focus.
                  autoFocus
                  currency={account.currency}
                  defaultDirection={isDebt(account.type) ? 'out' : 'in'}
                  {...field}
                  {...props}
                />
              )}
            </Field>
          )}
        />
        <Controller
          control={control}
          name="date"
          render={({ field, fieldState }) => (
            <Field
              label="At the end of"
              hint="Later transactions count from this balance. Those of this day or before no longer change it."
              error={fieldState.error?.message}
            >
              {(props) => <DatePicker max={lastDay} {...field} {...props} />}
            </Field>
          )}
        />
      </FormFields>
    </FormDialog>
  );
}
