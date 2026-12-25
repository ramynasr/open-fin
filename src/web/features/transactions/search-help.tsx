import { CircleHelp } from 'lucide-react';
import { InputGroupButton } from '@/web/components/ui/input-group';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@/web/components/ui/popover';

/** Every one of these is run through the parser by a test. */
export const examples: [search: string, meaning: string][] = [
  ['green tea', 'These words in a payee, a note or the bank’s text'],
  ['category:groceries', 'A category and what is under it'],
  ['category:=food', 'Only what is directly in it'],
  ['payee:"Harbour Bakery"', 'A name with spaces'],
  ['tag:cottage,work', 'Either of two'],
  ['account:everyday', 'An account'],
  ['payee:none', 'Without a payee. Also category: and tag:'],
  ['-category:fuel', 'All but this'],
  ['amount:>50', 'More than 50, in or out. Also <=20 and 50..100'],
  ['amount:12,50', 'The same as 12.50. A comma is not a list here'],
  ['date:this-month', 'Also last-3-months, 2026-03 and 2026-01-15..'],
  ['kind:transfer', 'Also income and spending'],
  ['is:pending', 'Also reviewed, flagged, refund, in and out'],
  ['not:reviewed', 'The opposite'],
  ['has:file', 'With files attached. -has:file is without'],
];

/** On the page of one account, a search cannot name another. */
export function SearchHelp({ isOneAccount }: { isOneAccount: boolean }) {
  return (
    <Popover>
      <PopoverTrigger render={<InputGroupButton size="icon-xs" aria-label="How to search" />}>
        <CircleHelp aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="max-h-(--available-height) w-[min(26rem,calc(100vw-1.5rem))] overflow-y-auto p-4"
      >
        <PopoverTitle>How to search</PopoverTitle>
        <PopoverDescription>
          Put terms after each other to narrow the list. The filters beside this field show the same
          search, so use whichever is quicker.
        </PopoverDescription>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
          {examples
            .filter(([search]) => !(isOneAccount && search.startsWith('account:')))
            .map(([search, meaning]) => (
              <div key={search} className="contents">
                <dt>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs whitespace-nowrap">
                    {search}
                  </code>
                </dt>
                <dd className="text-xs/5 text-muted-foreground">{meaning}</dd>
              </div>
            ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
