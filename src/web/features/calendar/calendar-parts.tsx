import { cn } from 'cn';
import { SearchX, TriangleAlert } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { accountIdsText } from '@/shared/calendar';
import { AccountPicker } from '@/web/components/account-picker';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useReference } from '@/web/lib/reference';
import { type CalendarSearch, noDay, type OnChange } from './calendar-search';

/** The accounts of the app by their id. */
export function useAccounts() {
  const { data: reference } = useReference();
  const accounts = useMemo(
    () => new Map(reference?.accounts.map((account) => [account.id, account])),
    [reference],
  );
  return { accounts, nameOf: (id: string) => accounts.get(id)?.name ?? 'Another account' };
}

interface ChosenAccountsProps {
  search: CalendarSearch;
  /** Which accounts it is about while none is chosen. */
  placeholder: string;
  onChange: OnChange;
}

export function ChosenAccounts({ search, placeholder, onChange }: ChosenAccountsProps) {
  return (
    <div className="w-full sm:w-64">
      <AccountPicker
        multiple
        label="Accounts"
        placeholder={placeholder}
        value={search.account ? accountIdsText.parse(search.account) : []}
        onChange={(ids) => onChange({ account: ids.join('.') || undefined, ...noDay })}
      />
    </div>
  );
}

interface AnswerProps<T> {
  data: T | undefined;
  error: Error | null;
  refetch: () => unknown;
  isPlaceholderData: boolean;
  /** One of the accounts is gone. */
  isMissing: boolean;
  /** For screen readers, while the first answer is loading. */
  label: string;
  onChange: OnChange;
  /** `isStale` tells that the data belongs to the choice from before, so that no day may open. */
  children: (data: T, isStale: boolean) => ReactNode;
}

/** What the server answered, or what is the matter. */
export function Answer<T>({
  data,
  error,
  refetch,
  isPlaceholderData,
  isMissing,
  label,
  onChange,
  children,
}: AnswerProps<T>) {
  // Before the data: what was shown of an account must not stay when the account is gone.
  if (isMissing) {
    return (
      <EmptyState
        icon={SearchX}
        title="No such account"
        description="One of the accounts in this link may have been deleted."
        action={
          <Button onClick={() => onChange({ account: undefined, ...noDay })}>
            Look at the others
          </Button>
        }
      />
    );
  }
  if (data) {
    return (
      <div
        inert={isPlaceholderData}
        aria-busy={isPlaceholderData}
        className={cn(isPlaceholderData && 'opacity-60')}
      >
        {children(data, isPlaceholderData)}
      </div>
    );
  }
  if (error) return <ErrorState description={error.message} onRetry={() => void refetch()} />;
  return <LoadingState label={label} />;
}

/** Says so when recurring items are missing before the end of what is shown. */
export function HorizonNote({ horizon, until }: { horizon: string; until: string }) {
  if (horizon >= until) return null;
  return (
    <p className="flex items-start gap-2.5 rounded-lg border px-3 py-2">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      What repeats is worked out up to {formatDate(horizon)} only, so it is missing after that day.
      The daily update adds the rest.
    </p>
  );
}
