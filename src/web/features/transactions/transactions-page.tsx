import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { ListChecks, Plus } from 'lucide-react';
import { onlyAccount } from '@/shared/transactions';
import { PageShell } from '@/web/components/page-shell';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { useUrlFilter } from '@/web/lib/url-filter';
import { SuggestedTransfersLink } from '../transfers/transfers-page';
import { type RegisterSort, totalsQuery } from './queries';
import { Register } from './register';
import { useTransactionEditor } from './use-transaction-editor';

export function TransactionsPage() {
  const [filter, setFilter] = useUrlFilter();
  const search = useSearch({ from: '/transactions' });
  const { view, sort: sortedBy = 'date', order } = search;
  const sort: RegisterSort = { id: sortedBy, desc: order !== 'asc' };
  const editor = useTransactionEditor();
  // The only account on the page is most likely the one that something is added to.
  const add = () => editor.add(onlyAccount(filter));

  return (
    <PageShell
      title="Transactions"
      description="Every transaction from every account, in one list."
      actions={
        <>
          <ReviewButton
            isOn={view === 'review'}
            onChange={(isOn) =>
              // The button counts everything there is to review, so it shows exactly that.
              isOn
                ? setFilter({}, { view: 'review' })
                : setFilter((previous) => previous, { view: undefined })
            }
          />
          <SuggestedTransfersLink />
          <Button onClick={add}>
            <Plus aria-hidden /> Add transaction
          </Button>
        </>
      }
    >
      <Register
        filter={filter}
        view={view}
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

function ReviewButton({ isOn, onChange }: { isOn: boolean; onChange: (isOn: boolean) => void }) {
  const { data } = useQuery(totalsQuery({ view: 'review' }));
  return (
    <Button
      variant={isOn ? 'secondary' : 'outline'}
      aria-pressed={isOn}
      onClick={() => onChange(!isOn)}
    >
      <ListChecks aria-hidden /> To review
      {!!data?.count && <Badge>{data.count.toLocaleString('en-CA')}</Badge>}
    </Button>
  );
}
