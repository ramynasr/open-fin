import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Printer } from 'lucide-react';
import type { RegisterFilter } from '@/shared/transactions';
import { buttonVariants } from '@/web/components/ui/button';
import { paramsOf, type RegisterSort } from './queries';

/** The way from a list to its sheet for paper. The usual order stays out of the URL. */
export const PrintLink = ({
  filter,
  sort: { id, desc },
}: {
  filter: RegisterFilter;
  sort: RegisterSort;
}) => (
  <Link
    to="/transactions/print"
    search={
      {
        ...paramsOf(filter),
        ...(id !== 'date' && { sort: id }),
        ...(!desc && { order: 'asc' }),
      } as never
    }
    aria-label="Print"
    title="Every transaction of this list as a sheet to print"
    className={cn(buttonVariants({ variant: 'outline', size: 'icon' }))}
  >
    <Printer aria-hidden />
  </Link>
);

/** For the paper of the register itself: it only draws the rows in sight, which would pass for all of them. */
export const PartOnPaper = () => (
  <p className="hidden font-medium print:block">
    This page prints only the rows that are on screen. For every transaction of this list, choose
    Print beside Export.
  </p>
);
