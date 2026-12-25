import { cn } from 'cn';
import { Info, TriangleAlert, X } from 'lucide-react';
import type { Account } from '@/shared/accounts';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useDismissReminder } from './queries';

/** Under the name of an account in the list, once it is time for another file. */
export function ImportReminder({ account }: { account: Account }) {
  const { imported } = account;
  if (!imported || imported.state === 'fine') return null;
  const isLate = imported.state === 'late';
  const Icon = isLate ? TriangleAlert : Info;
  return (
    <span className="flex items-start gap-1 whitespace-normal text-xs text-muted-foreground">
      <Icon aria-hidden className={cn('mt-px size-3.5 shrink-0', isLate && 'text-destructive')} />
      {isLate
        ? `Not imported since ${formatDate(imported.through)}`
        : `Import a file by ${formatDate(imported.until)}`}
      <Dismiss account={account} />
    </span>
  );
}

/** The same on the page of the account, with what to do and why. */
export function ImportNote({ account }: { account: Account }) {
  const { imported } = account;
  if (!imported || imported.state === 'fine') return null;
  const { through, until, daysBack, state } = imported;
  const isLate = state === 'late';
  const Icon = isLate ? TriangleAlert : Info;
  const reach = `Your bank may only let you download the last ${daysBack} days`;
  return (
    <div role="note" className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden className={cn('mt-px size-3.5 shrink-0', isLate && 'text-destructive')} />
      <span className="min-w-0">
        {isLate
          ? `${reach}, so the days after ${formatDate(through)} may not all be there any more. Import what you can get, and correct the balance if it is off.`
          : `Import a file by ${formatDate(until)}. ${reach}.`}
      </span>
      <Dismiss account={account} />
    </div>
  );
}

function Dismiss({ account }: { account: Account }) {
  const { mutate, isPending } = useDismissReminder(account);
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      // As large as a finger needs on a phone, without making its line higher.
      className="relative -my-1 shrink-0 max-md:after:absolute max-md:after:-inset-2"
      aria-label={`Dismiss the import reminder of ${account.name}`}
      disabled={isPending}
      focusableWhenDisabled
      onClick={() => mutate()}
    >
      <X aria-hidden />
    </Button>
  );
}
