import { Ellipsis } from 'lucide-react';
import type { Account } from '@/shared/accounts';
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
import { type AskAccount, menuId } from './account-dialogs';
import { useUpdateAccount } from './queries';

const switches = [
  ['excludeFromPlan', 'Plan'],
  ['excludeFromReports', 'Reports'],
  ['excludeFromNetWorth', 'Net worth'],
] as const;

interface AccountMenuProps {
  account: Account;
  /** Opens a dialog; see `useAccountDialogs`. */
  onAsk: AskAccount;
}

/** Everything that can be done to an account, for its row and for its own page. */
export function AccountMenu({ account, onAsk }: AccountMenuProps) {
  const update = useUpdateAccount(account);

  const { name, closed, hidden, balance } = account;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id={menuId(account.id)}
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
        <DropdownMenuItem onClick={() => onAsk('edit', account)}>Edit…</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onAsk('correct', account)}>
          Correct the balance…
        </DropdownMenuItem>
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
            closed || balance === 0 ? update.mutate({ closed: !closed }) : onAsk('close', account)
          }
        >
          {closed ? 'Reopen' : balance === 0 ? 'Close' : 'Close…'}
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={() => onAsk('delete', account)}>
          Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
