import { Ellipsis } from 'lucide-react';
import { useState } from 'react';
import type { Account } from '@/shared/accounts';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Money } from '@/web/components/money';
import { Button } from '@/web/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/web/components/ui/dropdown-menu';
import { AccountFormDialog } from './account-form';
import { CorrectionDialog } from './correction-form';
import { useDeleteAccount, useUpdateAccount } from './queries';

const switches = [
  ['excludeFromPlan', 'Plan'],
  ['excludeFromReports', 'Reports'],
  ['excludeFromNetWorth', 'Net worth'],
] as const;

const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

function describeLoss({ transactionCount: count, recurring }: Account) {
  const lost =
    count === 1 ? 'its only transaction' : `all ${count.toLocaleString()} of its transactions`;
  return [
    `This removes the account for good${count > 0 ? `, with ${lost}` : ''}.`,
    recurring.length > 0 && `What repeats goes too: ${listOf.format(recurring)}.`,
    count > 0 &&
      'Payments from other accounts stay as transfers, still left out of spending and income, and you can recategorise them.',
    'To keep the record, close the account instead.',
  ]
    .filter(Boolean)
    .join(' ');
}

type DialogName = 'edit' | 'correct' | 'close' | 'delete';

/** Everything that can be done to an account, for its row and for its own page. */
export function AccountMenu({
  account,
  onDeleted,
}: {
  account: Account;
  onDeleted?: () => Promise<void>;
}) {
  const [dialog, setDialog] = useState<DialogName | null>(null);
  // Counts openings: the forms start anew each time.
  const [opened, setOpened] = useState(0);
  const update = useUpdateAccount(account);
  const remove = useDeleteAccount(account.id, onDeleted);

  function open(name: DialogName) {
    setDialog(name);
    setOpened(opened + 1);
  }
  const dialogProps = (name: DialogName) => ({
    open: dialog === name,
    onOpenChange: (isOpen: boolean) => setDialog(isOpen ? name : null),
  });
  const { name, closed, hidden, balance, currency } = account;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              className="max-md:size-11"
              aria-label={`Actions for ${name}`}
            />
          }
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52 max-md:[&_[role^=menuitem]]:min-h-10">
          <DropdownMenuItem onClick={() => open('edit')}>Edit…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => open('correct')}>Correct the balance…</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Leave out of</DropdownMenuLabel>
            {switches.map(([key, label]) => (
              <DropdownMenuCheckboxItem
                key={key}
                checked={account[key]}
                // Until the new state shows, another press would send the same again.
                disabled={update.isPending}
                onCheckedChange={(checked) => update.mutate({ [key]: checked })}
              >
                {label}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => update.mutate({ hidden: !hidden })}>
            {hidden ? 'Stop hiding' : 'Hide'}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              closed || balance === 0 ? update.mutate({ closed: !closed }) : open('close')
            }
          >
            {closed ? 'Reopen' : balance === 0 ? 'Close' : 'Close…'}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => open('delete')}>
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AccountFormDialog key={`edit${opened}`} account={account} {...dialogProps('edit')} />
      <CorrectionDialog key={`correct${opened}`} account={account} {...dialogProps('correct')} />
      <ConfirmDialog
        {...dialogProps('close')}
        title={`Close ${name}?`}
        description={
          <>
            It still has a balance of <Money amount={balance} currency={currency} />. Closing keeps
            that balance and every transaction, and you can reopen the account at any time.
          </>
        }
        confirmLabel="Close account"
        pending={update.isPending}
        onConfirm={() => update.mutate({ closed: true }, { onSettled: () => setDialog(null) })}
      />
      <ConfirmDialog
        {...dialogProps('delete')}
        title={`Delete ${name}?`}
        description={describeLoss(account)}
        confirmLabel="Delete account"
        destructive
        typeToConfirm={name}
        pending={remove.isPending}
        onConfirm={() => remove.mutate(name, { onError: () => setDialog(null) })}
      />
    </>
  );
}
