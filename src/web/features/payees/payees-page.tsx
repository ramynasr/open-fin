import { Store } from 'lucide-react';
import { useMemo } from 'react';
import type { PayeeItem } from '@/shared/payees';
import type { DataColumn } from '@/web/components/data-table';
import { PageShell } from '@/web/components/page-shell';
import { PayeePicker } from '@/web/components/payee-input';
import { EmptyState } from '@/web/components/states';
import { api, send } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { RecordList } from '../records/record-list';
import { mergePayees, payeesQuery } from './api';
import { PayeeForm } from './payee-form';

export function PayeesPage() {
  const { data } = useReference();
  const categoryNames = useMemo(
    () => new Map(data?.categories.map(({ id, name }) => [id, name])),
    [data],
  );
  const columns = useMemo<DataColumn<PayeeItem>[]>(
    () => [
      {
        id: 'category',
        header: 'Default category',
        value: ({ defaultCategoryId }) => categoryNames.get(defaultCategoryId ?? ''),
      },
      {
        id: 'lastUsed',
        header: 'Last used',
        value: ({ lastUsed }) => lastUsed,
        cell: ({ lastUsed }) => lastUsed && formatDate(lastUsed),
        sortDescFirst: true,
        width: 140,
      },
    ],
    [categoryNames],
  );
  return (
    <PageShell title="Payees" description="The people and businesses on your transactions.">
      <RecordList
        feature="payees"
        query={payeesQuery}
        nameCell={({ name }) => <span className="block truncate">{name}</span>}
        columns={columns}
        cardDetail={({ lastUsed, defaultCategoryId }) =>
          [categoryNames.get(defaultCategoryId ?? ''), lastUsed && formatDate(lastUsed)]
            .filter(Boolean)
            .join(' · ')
        }
        filterFor={(id) => ({ payeeIds: [id] })}
        usage={(id) => send(api.payees[':id'].usage.$get({ param: { id } }))}
        remove={(id) => send(api.payees[':id'].$delete({ param: { id } }))}
        merge={mergePayees}
        picker={(target, offers) => <PayeePicker label="Payee" {...target} offers={offers} />}
        form={(payee, dialog) => <PayeeForm payee={payee} {...dialog} />}
        mergeNote="It keeps its own default category, or takes one over if it has none."
        consequence={({ transactions, rules }) => (
          <>
            {transactions > 0 && (
              <p>
                Those transactions stay. Without a payee they show the bank’s own text, and a rule
                can give them another.
              </p>
            )}
            {rules > 0 && <p>Rules that give this payee stop doing so. What else they do stays.</p>}
          </>
        )}
        empty={
          <EmptyState
            icon={Store}
            title="No payees yet"
            description="They appear here as you add or import transactions."
          />
        }
      />
    </PageShell>
  );
}
