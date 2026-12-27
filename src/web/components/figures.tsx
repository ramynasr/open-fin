import { cn } from 'cn';
import { TriangleAlert } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useKeptFocus } from '@/web/features/accounts/use-kept-focus';
import { ErrorState, LoadingState } from './states';
import { Button } from './ui/button';

/** What says how a query stands, of `useQuery` and `useInfiniteQuery` alike. */
export interface Asked {
  data: unknown;
  isError: boolean;
  error?: Error | null;
  isFetching?: boolean;
  isPlaceholderData?: boolean;
  isFetchNextPageError?: boolean;
  refetch: (options?: { cancelRefetch?: boolean }) => unknown;
}

/** A next page that could not load says nothing about those that are here. The table tells of that one. */
const isOld = ({ data, isError, isFetchNextPageError }: Asked) =>
  isError && data !== undefined && !isFetchNextPageError;

interface Failure {
  isTrying: boolean;
  retry: () => void;
}

const Frame = createContext<(id: string, failure: Failure | null) => void>(() => {});

/**
 * Says once, above `children`, that figures in there could not be refreshed, however many of them:
 * see `FailedRefresh`. Every `PageShell` is one, and so is a panel with figures of its own.
 */
export function RefreshNotices({ children }: { children: ReactNode }) {
  const [failures, setFailures] = useState<ReadonlyMap<string, Failure>>(new Map());
  const report = useCallback((id: string, failure: Failure | null) => {
    setFailures((old) => {
      const next = new Map(old);
      if (failure) next.set(id, failure);
      else next.delete(id);
      return next;
    });
  }, []);
  const all = [...failures.values()];
  const hasFailed = all.length > 0;
  const isTrying = all.some((each) => each.isTrying);
  const box = useRef<HTMLDivElement>(null);
  // For the button that goes once the figures are here again.
  const keepsFocus = useKeptFocus(
    [hasFailed],
    () => box.current?.closest<HTMLElement>('[role=dialog], main') ?? null,
  );
  return (
    <Frame value={report}>
      <div
        ref={box}
        {...keepsFocus}
        className={cn(
          hasFailed &&
            'mb-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-destructive/50 bg-card px-3 py-2 print:hidden',
        )}
      >
        {hasFailed && <TriangleAlert aria-hidden className="size-4 shrink-0 text-destructive" />}
        {/* Always there, because a screen reader only tells what changes in what it knows already. */}
        <p aria-live="polite" className={cn(hasFailed && 'min-w-0 flex-1 basis-56')}>
          {hasFailed && 'These figures could not be refreshed, so they may be out of date.'}
        </p>
        {hasFailed && (
          <Button
            variant="outline"
            disabled={isTrying}
            // It was just pressed, and keeps the focus.
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={() => {
              for (const { retry } of all) retry();
            }}
          >
            {isTrying ? 'Trying again…' : 'Try again'}
          </Button>
        )}
      </div>
      {children}
    </Frame>
  );
}

/**
 * Has the page around it say so while the figures of these queries are from before, as they could not be
 * refreshed. It draws nothing itself.
 */
export function FailedRefresh({ of }: { of: readonly Asked[] }) {
  const report = useContext(Frame);
  const id = useId();
  const old = of.filter(isOld);
  const latest = useRef(old);
  latest.current = old;
  const hasFailed = old.length > 0;
  const isTrying = old.some(({ isFetching }) => isFetching);
  useEffect(() => {
    if (!hasFailed) return;
    // Two cards can have the same query, and the second must not stop what the first began.
    const retry = () => {
      for (const { refetch } of latest.current) void refetch({ cancelRefetch: false });
    };
    report(id, { isTrying, retry });
    return () => report(id, null);
  }, [report, id, hasFailed, isTrying]);
  return null;
}

interface KeptProps extends ComponentProps<'div'> {
  isStale: boolean;
}

/**
 * While `isStale`, what is in it still belongs to the filter or period from before. It stays in sight,
 * faded, and nothing in it can be pressed. What chooses the filter stays outside, and in use.
 * A `DataTable` has `stale` for the same.
 */
export const Kept = ({ isStale, className, ...props }: KeptProps) => (
  <div
    {...props}
    inert={isStale}
    aria-busy={isStale}
    className={cn(className, isStale && 'opacity-60')}
  />
);

interface FirstLoadProps {
  /** Everything that the page has to wait for. */
  of: readonly Asked[];
  /** Such as "The report could not load". */
  title: string;
  /** For screen readers, while it loads. */
  label: string;
}

/** Before there is anything to show: that it loads, or that it could not. */
export function FirstLoad({ of, title, label }: FirstLoadProps) {
  const failed = of.filter(({ data, isError }) => isError && data === undefined);
  if (failed.length === 0) return <LoadingState label={label} />;
  return (
    <ErrorState
      title={title}
      error={failed[0]?.error}
      onRetry={() => {
        for (const { refetch } of failed) void refetch();
      }}
    />
  );
}

interface FiguresProps<Data> extends Omit<FirstLoadProps, 'of'> {
  /** The query of the figures. */
  of: Asked;
  /** Others that it cannot be shown without, such as the names of categories. */
  needs?: readonly Asked[];
  /** Undefined until all of these are here. */
  data: Data | undefined;
  className?: string;
  children: (data: Data, isStale: boolean) => ReactNode;
}

/**
 * The figures of a page in each state of their query: the first load, one that failed, the figures of the
 * filter before, and those that could not be refreshed.
 */
export function Figures<Data>({
  of,
  needs = [],
  data,
  className,
  children,
  ...texts
}: FiguresProps<Data>) {
  if (data === undefined) return <FirstLoad of={[of, ...needs]} {...texts} />;
  const isStale = of.isPlaceholderData === true;
  return (
    <>
      <FailedRefresh of={[of]} />
      <Kept isStale={isStale} className={className}>
        {children(data, isStale)}
      </Kept>
    </>
  );
}
