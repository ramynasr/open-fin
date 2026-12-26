import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { ListChecks, Plus } from 'lucide-react';
import { onlyAccount } from '@/shared/transactions';
import { PageShell } from '@/web/components/page-shell';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { useUrlFilter } from '@/web/lib/url-filter';
import { focusPage } from '../accounts/use-kept-focus';
import { SuggestedTransfersLink } from '../transfers/transfers-page';
import { BinLink } from './bin-page';
import { LinkedTransaction } from './linked-transaction';
import { type RegisterSort, totalsQuery } from './queries';
import { Register } from './register';
import { useTransactionEditor } from './use-transaction-editor';

export function TransactionsPage() {
  const [filter, setFilter] = useUrlFilter();
  const search = useSearch({ from: '/transactions' });
  const { view, sort: sortedBy = 'date', order, open: linkedId, ignored } = search;
  const sort: RegisterSort = { id: sortedBy, desc: order !== 'asc' };
  const change: typeof setFilter = (next, own) => setFilter(next, { ignored: undefined, ...own });
  const editor = useTransactionEditor();
  const navigate = useNavigate({ from: '/transactions' });
  /** The link has done its work, so neither Back nor a reload opens the transaction again. */
  const forgetLink = () =>
    void navigate({
      search: (previous) => ({ ...previous, open: undefined }),
      replace: true,
      resetScroll: false,
    });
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
                ? change({}, { view: 'review' })
                : change((previous) => previous, { view: undefined })
            }
          />
          <SuggestedTransfersLink />
          <BinLink />
          <Button onClick={add}>
            <Plus aria-hidden /> Add transaction
          </Button>
        </>
      }
    >
      {linkedId && (
        <LinkedTransaction
          key={linkedId}
          id={linkedId}
          onFound={(transaction) => {
            // Whoever closes the dialog goes on from the page, because what they pressed is gone.
            focusPage();
            editor.edit(transaction);
            forgetLink();
          }}
          onDismiss={() => {
            forgetLink();
            focusPage();
          }}
        />
      )}
      {ignored && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-destructive">
          <p>
            This link has a part that cannot be read ({ignored.split('.').join(', ')}), so the list
            is not narrowed by it.
          </p>
          <Button variant="outline" size="sm" onClick={() => change((previous) => previous)}>
            Got it
          </Button>
        </div>
      )}
      <Register
        filter={filter}
        view={view}
        onFilterChange={change}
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
