import { useEffect, useState } from 'react';
import { SegmentedControl } from '@/web/components/segmented-control';
import { TransactionChoice, useTransactionSearch } from '@/web/components/transaction-choice';
import { useReference } from '@/web/lib/reference';
import { demoRows } from './demo-data';

const states = [
  { value: 'ready', label: 'Populated' },
  { value: 'loading', label: 'Loading' },
  { value: 'error', label: 'Error' },
] as const;

/** How long the answer to a search takes here, in which the rows of before stay. */
const delay = 800;

/** Two of one payee on one day, which differ in the amount only, and a few others. */
const rows = demoRows.slice(0, 5).flatMap(({ id, date, payee, amount }, index) => {
  const row = { id, date, amount, name: index === 3 ? null : payee };
  return index === 0 ? [row, { ...row, id: `${id}-again`, amount: amount * 2 }] : [row];
});

/** The rows are invented; the account that they name is the first one of the database. */
export function ChoiceDemo() {
  const accountId = useReference().data?.accounts[0]?.id ?? '';
  const [state, setState] = useState<(typeof states)[number]['value']>('ready');
  const search = useTransactionSearch();
  const { text } = search;
  const [answered, setAnswered] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setAnswered(text), delay);
    return () => clearTimeout(timer);
  }, [text]);
  const found =
    state === 'ready'
      ? rows
          .filter(({ name }) => (name ?? '').toLowerCase().includes(answered.toLowerCase()))
          .map((row) => ({ ...row, accountId }))
      : [];
  return (
    <div className="max-w-lg space-y-4 rounded-xl border bg-card p-4">
      <SegmentedControl label="Choice state" options={states} value={state} onChange={setState} />
      <TransactionChoice
        search={search}
        hint="Search for “zebra” to find nothing"
        label="Transactions to link"
        source={{
          isPending: state === 'loading',
          error: state === 'error' ? new Error('The server is taking a nap.') : null,
          isPlaceholderData: state === 'ready' && answered !== text,
          refetch: () => setState('ready'),
        }}
        found={found}
        currency="CAD"
        empty="No transaction matches."
      />
      <output className="block text-muted-foreground">
        Chosen: {search.chosenOf(found)?.id ?? 'nothing yet'}
      </output>
    </div>
  );
}
