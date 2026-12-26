import { Store } from 'lucide-react';
import { useMemo } from 'react';
import type { PayeeItem } from '@/shared/payees';
import type { DataColumn } from '@/web/components/data-table';
import { PageShell } from '@/web/components/page-shell';
import { PayeePicker } from '@/web/components/payee-input';
import { EmptyState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { api, send } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { comesBack } from '../records/dialogs';
import { RecordList } from '../records/record-list';
import { deletePayee, deletePayees, mergePayees, payeesQuery } from './api';
import { mergeNote, PayeeForm } from './payee-form';

export function PayeesPage() {
  const { data } = useReference();
  const categories = useMemo(
    () => new Map(data?.categories.map((category) => [category.id, category])),
    [data],
  );
  const columns = useMemo<DataColumn<PayeeItem>[]>(
    () => [
      {
        id: 'category',
        header: 'Default category',
        value: ({ defaultCategoryId }) => categories.get(defaultCategoryId ?? '')?.name,
        cell: ({ defaultCategoryId }) => {
          const category = categories.get(defaultCategoryId ?? '');
          return (
            category && (
              <span className="flex items-center gap-2">
                <span className="truncate">{category.name}</span>
                {category.hidden && <Badge variant="outline">Hidden</Badge>}
              </span>
            )
          );
        },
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
    [categories],
  );
  return (
    <PageShell title="Payees" description="The people and businesses on your transactions.">
      <RecordList
        feature="payees"
        query={payeesQuery}
        nameCell={({ name }) => <span className="block truncate">{name}</span>}
        columns={columns}
        cardDetail={({ lastUsed, defaultCategoryId }) => {
          const category = categories.get(defaultCategoryId ?? '');
          return [
            category && `${category.name}${category.hidden ? ' (hidden)' : ''}`,
            lastUsed && formatDate(lastUsed),
          ]
            .filter(Boolean)
            .join(' · ');
        }}
        filterFor={(id) => ({ payeeIds: [id] })}
        usage={(id) => send(api.payees[':id'].usage.$get({ param: { id } }))}
        remove={deletePayee}
        removeMany={deletePayees}
        merge={mergePayees}
        picker={(target, offers) => <PayeePicker label="Payee" {...target} offers={offers} />}
        form={(payee, dialog) => <PayeeForm payee={payee} {...dialog} />}
        mergeNote={mergeNote('It')}
        consequence={({ transactions, inBin, rules }) => (
          <>
            {transactions > 0 && (
              <p>
                {transactions === 1
                  ? 'That transaction stays. Without a payee it shows the bank’s own text, and a rule can give it another.'
                  : 'Those transactions stay. Without a payee they show the bank’s own text, and a rule can give them another.'}
              </p>
            )}
            {inBin > 0 && <p>{comesBack(inBin, 'without a payee')}</p>}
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
