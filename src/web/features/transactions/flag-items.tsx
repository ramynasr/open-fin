import { FlagOff } from 'lucide-react';
import { transactionFlags } from '@/shared/lists';
import type { Transaction } from '@/shared/transactions';
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '@/web/components/ui/dropdown-menu';
import { FlagMark, flagName } from './cells';

/** The flags in one line of a menu, with a way to have none. */
export function FlagItems({ onChoose }: { onChoose: (flag: Transaction['flag']) => void }) {
  return (
    <DropdownMenuGroup className="flex justify-between">
      <DropdownMenuLabel className="sr-only">Flag</DropdownMenuLabel>
      {[...transactionFlags, null].map((flag) => {
        const name = flagName(flag);
        return (
          <DropdownMenuItem
            key={name}
            aria-label={name}
            title={name}
            className="p-1.5"
            onClick={() => onChoose(flag)}
          >
            {flag ? <FlagMark flag={flag} /> : <FlagOff aria-hidden />}
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuGroup>
  );
}
