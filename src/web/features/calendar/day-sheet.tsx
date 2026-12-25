import { Link } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { filterToParams } from '@/shared/filters';
import { buttonVariants } from '@/web/components/ui/button';
import { Sheet, SheetContent } from '@/web/components/ui/sheet';

interface DaySheetProps<T> {
  /** What is open. The panel is closed while it is null. */
  open: T | null;
  onClose: () => void;
  children: (shown: T) => ReactNode;
}

/** A panel at the side for one day. */
export function DaySheet<T>({ open, onClose, children }: DaySheetProps<T>) {
  // What was open stays in the panel while it slides out.
  const last = useRef<T | null>(null);
  if (open !== null) last.current = open;
  return (
    <Sheet open={open !== null} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        {last.current !== null && children(last.current)}
      </SheetContent>
    </Sheet>
  );
}

/** The foot of a panel: leads to exactly the transactions of a day in these accounts, or in all. */
export function RegisterLink({ date, accountIds }: { date: string; accountIds?: string[] }) {
  return (
    <div className="border-t bg-muted/50 px-5 py-3">
      <Link
        to="/transactions"
        // The register keeps its filter under the same names.
        search={
          filterToParams({ accountIds, dates: { kind: 'fixed', from: date, to: date } }) as never
        }
        className={buttonVariants({ variant: 'outline' })}
      >
        Open in Transactions <ArrowUpRight aria-hidden />
      </Link>
    </div>
  );
}
