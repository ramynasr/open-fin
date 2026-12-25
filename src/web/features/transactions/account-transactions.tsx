import { Plus } from 'lucide-react';
import { useState } from 'react';
import type { Filter } from '@/shared/filters';
import type { RegisterFilter } from '@/shared/transactions';
import { Button } from '@/web/components/ui/button';
import type { RegisterSort } from './queries';
import { Register } from './register';
import { useTransactionEditor } from './use-transaction-editor';

/**
 * The register of one account with its heading, for a place inside another page. Its search, filters and order are not
 * in the URL, which belongs to that page.
 */
export function AccountTransactions({ accountId }: { accountId: string }) {
  const [{ filter, view }, setShown] = useState<{ filter: Filter; view?: RegisterFilter['view'] }>({
    filter: {},
  });
  const [sort, setSort] = useState<RegisterSort>({ id: 'date', desc: true });
  const editor = useTransactionEditor();
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base">Transactions</h2>
        <Button variant="outline" onClick={() => editor.add(accountId)}>
          <Plus />
          Add transaction
        </Button>
      </div>
      <Register
        accountId={accountId}
        filter={filter}
        view={view}
        onFilterChange={(change, own = {}) =>
          setShown((old) => ({
            filter: typeof change === 'function' ? change(old.filter) : change,
            view: 'view' in own ? (own.view as RegisterFilter['view']) : old.view,
          }))
        }
        sort={sort}
        onSortChange={setSort}
        onOpen={editor.edit}
        onAdd={() => editor.add(accountId)}
      />
      {editor.dialog}
    </>
  );
}
