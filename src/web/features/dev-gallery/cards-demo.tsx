import { useState } from 'react';
import { MoveHandle } from '@/web/components/move-handle';
import { OtherCurrencies, OverviewCard } from '@/web/components/overview-card';
import { StatCard } from '@/web/components/stat-card';
import { formatCents } from './demo-data';

const refetch = () => Promise.reject();
const states = [
  { title: 'Ready', query: { data: 86_000, isError: false, refetch } },
  { title: 'With nothing', query: { data: 0, isError: false, refetch } },
  { title: 'Loading', query: { data: undefined, isError: false, refetch } },
  {
    title: 'Failed once',
    query: { data: undefined, isError: false, failureCount: 1, refetch },
  },
  { title: 'Failed', query: { data: undefined, isError: true, refetch } },
];

/** A card on the overview in each of its states, and a list whose rows move. */
export function CardsDemo() {
  const [names, setNames] = useState(['Chequing', 'Savings', 'Travel card']);
  const place = (name: string, position: number) =>
    setNames((all) => all.filter((other) => other !== name).toSpliced(position, 0, name));
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {states.map(({ title, query }) => (
          <OverviewCard
            key={title}
            title={title}
            link={{ to: '/' }}
            note={() => 'May 2026, CAD'}
            query={query}
            isEmpty={(amount) => amount === 0}
            empty="Nothing yet. What you save shows here."
          >
            {(amount) => (
              <>
                <StatCard label="Saved" value={formatCents(amount)} />
                <OtherCurrencies amounts={[{ currency: 'USD', amount: 4_200 }]} />
              </>
            )}
          </OverviewCard>
        ))}
      </div>
      <ul aria-label="Rows that move" className="max-w-xs rounded-xl border bg-card p-2">
        {names.map((name, position) => (
          <li key={name} data-row={name} className="flex items-center gap-2">
            <MoveHandle
              name={name}
              position={position}
              count={names.length}
              onPlace={(next) => place(name, next)}
              onPlaceAt={(other) => place(name, names.indexOf(other))}
              onSave={() => {}}
              onGrab={() => () => setNames(names)}
            />
            {name}
          </li>
        ))}
      </ul>
    </>
  );
}
