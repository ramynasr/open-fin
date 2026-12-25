import { useSearch } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { PageShell } from '@/web/components/page-shell';
import { Button } from '@/web/components/ui/button';
import { useUrlFilter } from '@/web/lib/url-filter';
import type { RegisterSort } from './queries';
import { Register } from './register';
import { useTransactionEditor } from './use-transaction-editor';

export function TransactionsPage() {
  const [filter, setFilter] = useUrlFilter();
  const search = useSearch({ from: '/transactions' });
  const sort: RegisterSort = { id: search.sort ?? 'date', desc: search.order !== 'asc' };
  const editor = useTransactionEditor();
  const { accountIds = [], exclude } = filter;
  // The only account on the page is most likely the one that something is added to.
  const accountId =
    accountIds.length === 1 && !exclude?.includes('accounts') ? accountIds[0] : undefined;
  const add = () => editor.add(accountId);

  return (
    <PageShell
      title="Transactions"
      description="Every transaction from every account, in one list."
      actions={
        <Button onClick={add}>
          <Plus aria-hidden /> Add transaction
        </Button>
      }
    >
      <Register
        filter={filter}
        onFilterChange={setFilter}
        sort={sort}
        onSortChange={({ id, desc }) =>
          // What a page opens with stays out of its URL.
          setFilter((previous) => previous, {
            sort: id === 'date' ? undefined : id,
            order: desc ? undefined : 'asc',
          })
        }
        onOpen={editor.edit}
        onAdd={add}
      />
      {editor.dialog}
    </PageShell>
  );
}
