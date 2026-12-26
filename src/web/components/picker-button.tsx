import { cn } from 'cn';
import { ChevronsUpDown } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Button } from '@/web/components/ui/button';

/** The closed state of every picker: a button as wide as its place, showing what is chosen. */
export function PickerButton({ className, children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="outline"
      className={cn('w-full min-w-0 shrink justify-between font-normal', className)}
      {...props}
    >
      <span className="flex min-w-0 items-center gap-2 truncate">{children}</span>
      <ChevronsUpDown aria-hidden className="text-muted-foreground" />
    </Button>
  );
}
