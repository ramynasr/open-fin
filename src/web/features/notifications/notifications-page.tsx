import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { Bell, CheckCheck, Settings } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useRef } from 'react';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { findPage, useKeptFocus } from '../accounts/use-kept-focus';
import { NoticeRow } from './notice-row';
import { noticeSettingsQuery, noticesQuery, unreadQuery, useMarkAllRead } from './queries';

/** The visit of this page from which the settings were opened. Back leads to the same visit again. */
let leftFrom: string | undefined;

/** Has the focus again after Back, as the browser drops it with the page that goes. */
function SettingsLink() {
  const link = useRef<HTMLAnchorElement>(null);
  const router = useRouter();
  useEffect(() => {
    if (leftFrom === undefined || leftFrom !== router.latestLocation.state.__TSR_key) return;
    leftFrom = undefined;
    const isFree = [document.body, findPage()].includes(document.activeElement as HTMLElement);
    // The router brings back the place on the page.
    if (isFree) link.current?.focus({ preventScroll: true });
  }, [router]);
  return (
    <Link
      ref={link}
      to="/settings/notifications"
      className={buttonVariants({ variant: 'outline' })}
      onClick={({ ctrlKey, metaKey, shiftKey }) => {
        // Those open another tab or window, and this page stays.
        if (!ctrlKey && !metaKey && !shiftKey) leftFrom = router.latestLocation.state.__TSR_key;
      }}
    >
      <Settings aria-hidden /> Notification settings
    </Link>
  );
}

export function NotificationsPage() {
  const { data } = useInfiniteQuery(noticesQuery);
  const unread = useQuery(unreadQuery);
  const markAll = useMarkAllRead();
  const seen = data?.pages.flatMap(({ items }) => items.map(({ id }) => id)) ?? [];
  const count = unread.data?.count;

  return (
    <PageShell
      title="Notifications"
      description="What happened that you may want to know about, newest first."
      actions={
        <>
          {seen.length > 0 && (
            <Button
              variant="outline"
              disabled={markAll.isPending || count === 0}
              // It was just pressed, and keeps the focus.
              focusableWhenDisabled
              className="data-disabled:opacity-50"
              onClick={() => markAll.mutate(seen)}
            >
              <CheckCheck aria-hidden /> {markAll.isPending ? 'Saving…' : 'Mark all as read'}
            </Button>
          )}
          <SettingsLink />
        </>
      }
    >
      <PausedNote />
      {seen.length > 0 && (
        <p role="status" className="mb-2 text-muted-foreground">
          {count === undefined ? '' : count === 0 ? 'All read' : `${count} unread`}
        </p>
      )}
      <NoticeList />
    </PageShell>
  );
}

/** Somebody who forgot the pause would take the silence for good news. */
function PausedNote() {
  const { data } = useQuery(noticeSettingsQuery);
  if (!data?.isPaused) return null;
  return (
    <p className="mb-4 max-w-prose rounded-lg border border-input/60 px-4 py-3">
      Notifications are paused, so nothing new is added here. You can end the pause in the
      notification settings.
    </p>
  );
}

function NoticeList() {
  const hintId = useId();
  const box = useRef<HTMLUListElement>(null);
  const {
    data,
    isError,
    isFetching,
    isFetchNextPageError,
    isFetchingNextPage,
    hasNextPage,
    ...list
  } = useInfiniteQuery(noticesQuery);
  // For the button that goes once the list is here again.
  const keepsFocus = useKeptFocus([isError], findPage);
  const notices = data?.pages.flatMap(({ items }) => items) ?? [];
  const titles = () => [...(box.current?.querySelectorAll<HTMLElement>('[data-notice]') ?? [])];

  function move(event: KeyboardEvent) {
    const all = titles();
    const at = all.indexOf(event.target as HTMLElement);
    if (at < 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    all[to]?.focus();
  }

  /**
   * The last one when older ones were asked for. The button may be gone once they are here, so the
   * focus goes to the first of them.
   */
  const lastBefore = useRef<string>(null);
  useEffect(() => {
    if (lastBefore.current === null) return;
    const next = titles()[notices.findIndex(({ id }) => id === lastBefore.current) + 1];
    if (!next) return;
    lastBefore.current = null;
    next.focus();
  });
  function showOlder() {
    lastBefore.current = notices.at(-1)?.id ?? null;
    void list.fetchNextPage();
  }

  if (!data) {
    if (!isError) return <LoadingState label="Loading the notifications" />;
    return (
      <ErrorState title="The notifications could not load" onRetry={() => void list.refetch()} />
    );
  }
  if (notices.length === 0) {
    return (
      <EmptyState
        icon={Bell}
        title="Nothing to tell yet"
        description="Large amounts, low balances and bills that fall due show up here once they happen. In the settings you choose which, and from which amount."
      />
    );
  }
  return (
    <>
      {isError && !isFetchNextPageError && (
        <div
          role="alert"
          {...keepsFocus}
          className="mb-3 flex flex-wrap items-center gap-3 text-destructive"
        >
          This list could not be refreshed, so it may be out of date.
          <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
            Try again
          </Button>
        </div>
      )}
      <p id={hintId} className="mb-2 text-xs text-muted-foreground max-md:sr-only">
        Press R to mark a notice as read or unread, and the arrow keys to go from one to the next.
      </p>
      <ul ref={box} aria-label="Notifications" className="space-y-1" onKeyDown={move}>
        {notices.map((notice) => (
          <NoticeRow key={notice.id} notice={notice} hintId={hintId} />
        ))}
      </ul>
      {hasNextPage && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button
            variant="outline"
            // Asking for more while the list refreshes would stop that.
            disabled={isFetching}
            focusableWhenDisabled
            className="data-disabled:opacity-50"
            onClick={showOlder}
          >
            {isFetchingNextPage ? 'Loading…' : 'Show older ones'}
          </Button>
          {isFetchNextPageError && (
            <span role="alert" className="text-destructive">
              The older notices could not load. Try again.
            </span>
          )}
        </div>
      )}
    </>
  );
}
