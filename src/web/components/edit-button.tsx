import type { ComponentProps } from 'react';
import { Button } from '@/web/components/ui/button';
import { useFormEdited } from '@/web/lib/form-edited';

/** A button in a form that changes a value, for example "No colour". The form counts it as an edit. */
export function EditButton({ onClick, ...props }: ComponentProps<typeof Button>) {
  const onEdit = useFormEdited();
  return (
    <Button
      {...props}
      onClick={(event) => {
        onEdit();
        onClick?.(event);
      }}
    />
  );
}
