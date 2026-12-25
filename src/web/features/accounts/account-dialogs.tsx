import { useState } from 'react';
import type { Account } from '@/shared/accounts';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Money } from '@/web/components/money';
import { AccountFormDialog } from './account-form';
import { CorrectionDialog } from './correction-form';
import { useDeleteAccount, useUpdateAccount } from './queries';

type DialogName = 'edit' | 'correct' | 'close' | 'delete';
export type AskAccount = (name: DialogName, account: Account) => void;

/** The button that opens the menu of an account, wherever its row is drawn by now. */
export const menuId = (accountId: string) => `actions-${accountId}`;

interface Options {
  onDeleted?: () => Promise<void>;
  /** Takes the focus when the account is no longer on the page. */
  restingPlace: () => HTMLElement | null;
}

/**
 * The dialogs that the menu of an account opens. The page draws them once, outside its table: a row
 * can be drawn anew or leave the list at any time, and would take a half-filled form with it.
 */
export function useAccountDialogs(options: Options) {
  const [asked, setAsked] = useState<{
    name: DialogName;
    account: Account;
    isOpen: boolean;
    /** Counts openings: the forms start anew each time. */
    count: number;
  }>();
  const ask: AskAccount = (name, account) =>
    setAsked((last) => ({ name, account, isOpen: true, count: (last?.count ?? 0) + 1 }));
  const dialogs = asked && (
    <AccountDialog
      // Not the number alone, which the page may use for a form of its own.
      key={`asked${asked.count}`}
      name={asked.name}
      account={asked.account}
      open={asked.isOpen}
      onOpenChange={(isOpen) => setAsked({ ...asked, isOpen })}
      {...options}
    />
  );
  return { ask, dialogs };
}

interface AccountDialogProps extends Options {
  name: DialogName;
  account: Account;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function AccountDialog({ name, account, onDeleted, restingPlace, ...state }: AccountDialogProps) {
  const update = useUpdateAccount(account);
  const remove = useDeleteAccount(account.id, onDeleted);
  const close = () => state.onOpenChange(false);
  const dialog = {
    ...state,
    finalFocus: () => document.getElementById(menuId(account.id)) ?? restingPlace(),
  };
  if (name === 'edit') return <AccountFormDialog account={account} {...dialog} />;
  if (name === 'correct') return <CorrectionDialog account={account} {...dialog} />;
  if (name === 'close') {
    return (
      <ConfirmDialog
        {...dialog}
        title={`Close ${account.name}?`}
        description={
          <>
            It still has a balance of <Money amount={account.balance} currency={account.currency} />
            . Closing keeps that balance and every transaction, and you can reopen the account at
            any time.
            {!account.excludeFromNetWorth &&
              ' From today on, your net worth leaves it out, so it changes by that balance.'}
          </>
        }
        confirmLabel="Close account"
        pending={update.isPending}
        onConfirm={() => update.mutate({ closed: true }, { onSettled: close })}
      />
    );
  }
  return (
    <ConfirmDialog
      {...dialog}
      title={`Delete ${account.name}?`}
      description={describeLoss(account)}
      confirmLabel="Delete account"
      destructive
      typeToConfirm={account.name}
      pending={remove.isPending}
      onConfirm={() => remove.mutate(account.name, { onSettled: close })}
    />
  );
}

const listOf = new Intl.ListFormat('en-CA', { type: 'conjunction' });

function describeLoss({ transactionCount: count, recurring, goals, refunds }: Account) {
  const lost =
    count === 1 ? 'its only transaction' : `all ${count.toLocaleString()} of its transactions`;
  const { expected, received } = refunds;
  const lostRefunds = [expected && `${expected} expected`, received && `${received} received`];
  return [
    `This removes the account for good${count > 0 ? `, with ${lost}` : ''}.`,
    recurring.length > 0 && `What repeats goes too: ${listOf.format(recurring)}.`,
    goals.length > 0 && `These goals lose what they saved and spent here: ${listOf.format(goals)}.`,
    expected + received > 0 &&
      `Its refunds go too: ${listOf.format(lostRefunds.filter((each) => each !== 0))}.`,
    count > 0 &&
      'Payments from other accounts stay as transfers, still left out of spending and income, and you can recategorise them.',
    'To keep the record, close the account instead.',
  ]
    .filter(Boolean)
    .join(' ');
}
