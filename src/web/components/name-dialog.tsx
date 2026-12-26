import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { tidyName } from '@/shared/names';
import { recordName } from '@/shared/records';
import { ApiError } from '@/web/lib/api';
import { Field } from './field';
import { FormDialog } from './form-dialog';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';

const formSchema = z.object({ name: recordName, pinned: z.boolean() });

interface NameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  name: string;
  pinned: boolean;
  /** Says where a pinned one goes. */
  pinLabel: string;
  /** Until this is done the dialog stays open. A name that is taken is said at the field. */
  save: (values: z.infer<typeof formSchema>) => Promise<unknown>;
  finalFocus?: () => HTMLElement | null;
  /** What gets saved under the name. */
  children?: ReactNode;
}

/** Asks for the name of something to save, and whether to pin it. Give it another `key` each time it opens. */
export function NameDialog({
  title,
  name,
  pinned,
  pinLabel,
  save,
  children,
  ...dialog
}: NameDialogProps) {
  const { register, handleSubmit, formState, watch, setValue } = useForm({
    defaultValues: { name, pinned },
    resolver: zodResolver(formSchema),
  });
  const { mutate, error, isPending, variables } = useMutation({ mutationFn: save });
  const isTaken = error instanceof ApiError && error.code === 'name_taken';
  const isSent = tidyName(watch('name')) === tidyName(variables?.name ?? '');
  return (
    <FormDialog
      {...dialog}
      title={title}
      size="sm"
      onSubmit={handleSubmit((values) =>
        mutate(values, { onSuccess: () => dialog.onOpenChange(false) }),
      )}
      pending={isPending}
      dirty={formState.isDirty}
      errors={error && !isTaken ? [error.message] : []}
    >
      <Field
        label="Name"
        error={formState.errors.name?.message ?? (isTaken && isSent && error.message)}
      >
        {(tied) => <Input autoComplete="off" {...register('name')} {...tied} />}
      </Field>
      {children}
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox is the control */}
      <label className="flex items-center gap-2">
        <Checkbox
          checked={watch('pinned')}
          onCheckedChange={(isOn) => setValue('pinned', isOn, { shouldDirty: true })}
        />
        {pinLabel}
      </label>
    </FormDialog>
  );
}
