import { zodResolver } from '@hookform/resolvers/zod';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { recordColour, recordName } from '@/shared/records';
import type { TagItem } from '@/shared/tags';
import { ColorSwatchPicker } from '@/web/components/appearance-pickers';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { api, send } from '@/web/lib/api';
import { type RecordFormProps, useRecordChange } from '../records/changes';
import { formErrors, NameField } from '../records/dialogs';
import { mergeTags } from './api';

const schema = z.object({ name: recordName, colour: recordColour });
type Values = z.infer<typeof schema>;

/** Without a tag it adds one. Give it another `key` each time it opens. */
export function TagForm({
  tag,
  onSaved,
  onMerged,
  ...dialog
}: RecordFormProps & { tag?: TagItem }) {
  const { control, formState, getValues, handleSubmit } = useForm<Values>({
    defaultValues: { name: tag?.name ?? '', colour: tag?.colour ?? null },
    resolver: zodResolver(schema),
  });
  const close = () => dialog.onOpenChange(false);
  const change = useRecordChange('tags', () => {
    close();
    onSaved?.(getValues('name'));
  });
  const save = handleSubmit((json) =>
    change.mutate(() =>
      tag
        ? send(api.tags[':id'].$patch({ param: { id: tag.id }, json }))
        : send(api.tags.$post({ json })),
    ),
  );
  return (
    <FormDialog
      {...dialog}
      title={tag ? 'Edit tag' : 'Add a tag'}
      submitLabel={tag ? 'Save' : 'Add tag'}
      onSubmit={save}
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
            feature="tags"
            saveError={change.error}
            self={tag}
            merge={(toId) => mergeTags(tag ? [tag.id] : [], toId)}
            hasOtherChanges={Boolean(formState.dirtyFields.colour)}
            onMerged={() => {
              close();
              onMerged?.();
            }}
          />
        )}
      />
      <Controller
        control={control}
        name="colour"
        render={({ field: { value, onChange } }) => (
          <Field label="Colour" hint={value === null && 'Without one, the app picks a colour.'}>
            <ColorSwatchPicker label="Colour" value={value} onChange={onChange} />
          </Field>
        )}
      />
    </FormDialog>
  );
}
