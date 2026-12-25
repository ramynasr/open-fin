import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { none } from '@/shared/filters';
import { idSchema } from '@/shared/ids';
import type { PayeeItem } from '@/shared/payees';
import { recordName } from '@/shared/records';
import { CategoryPicker } from '@/web/components/category-picker';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { api, send } from '@/web/lib/api';
import { type RecordFormProps, useRecordChange } from '../records/changes';
import { formErrors, NameField } from '../records/dialogs';
import { mergePayees } from './api';

const schema = z.object({ name: recordName, defaultCategoryId: idSchema.nullable() });

export const mergeNote = (kept: string) =>
  `${kept} keeps its own default category, or takes one over if it has none.`;

/** Give it another `key` each time it opens. */
export function PayeeForm({
  payee,
  onSaved,
  onMerged,
  ...dialog
}: RecordFormProps & { payee: PayeeItem }) {
  const { id, name, defaultCategoryId } = payee;
  const { control, formState, getValues, handleSubmit } = useForm<z.infer<typeof schema>>({
    defaultValues: { name, defaultCategoryId },
    resolver: zodResolver(schema),
  });
  const close = () => dialog.onOpenChange(false);
  const change = useRecordChange('payees', () => {
    close();
    onSaved?.(getValues('name'));
  });
  return (
    <FormDialog
      {...dialog}
      title="Edit payee"
      onSubmit={handleSubmit((json) =>
        change.mutate(() => send(api.payees[':id'].$patch({ param: { id }, json }))),
      )}
      pending={change.isPending}
      dirty={formState.isDirty}
      errors={formErrors(change.error)}
    >
      <Controller
        control={control}
        name="name"
        render={(controls) => (
          <NameField
            {...controls}
            feature="payees"
            hint="A new name shows on every transaction of this payee."
            saveError={change.error}
            self={payee}
            merge={(toId) => mergePayees([id], toId)}
            mergeNote={mergeNote}
            hasOtherChanges={Boolean(formState.dirtyFields.defaultCategoryId)}
            onMerged={() => {
              close();
              onMerged?.();
            }}
          />
        )}
      />
      <Controller
        control={control}
        name="defaultCategoryId"
        render={({ field: { value, onChange, ...field } }) => (
          <Field
            label="Default category"
            hint="Where new transactions of this payee go first. Those you have stay as they are."
          >
            <CategoryPicker
              {...field}
              label="Default category"
              allowNone
              includeTransfers
              value={value ?? none}
              onChange={(next) => onChange(next === none ? null : next)}
            />
          </Field>
        )}
      />
    </FormDialog>
  );
}
