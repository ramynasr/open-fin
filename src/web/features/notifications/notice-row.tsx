import { useRouter } from '@tanstack/react-router';
import { cn } from 'cn';
import { Mail, MailOpen } from 'lucide-react';
import { Fragment, type KeyboardEvent, type MouseEvent, useId } from 'react';
import { isPageLink, type Notice, type NoticeText } from '@/shared/notifications';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { formatDate } from '@/web/lib/date-text';
import { useMarkNotice } from './queries';

const moment = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeStyle: 'short' });

const readKeys = { 'aria-keyshortcuts': 'R', 'data-notice': '' } as const;

/**
 * One notice: a link to what it is about, which takes the whole row. The button beside it has no Tab
 * stop, because the key R on the link does the same.
 */
export function NoticeRow({ notice, hintId }: { notice: Notice; hintId: string }) {
  const { history } = useRouter();
  const mark = useMarkNotice();
  const textId = useId();
  const isNew = notice.readAt === null;
  const isBusy = mark.isPending;
  // A notice leads to a page of the app or nowhere, whatever the server says.
  const link = notice.link !== null && isPageLink(notice.link) ? notice.link : null;
  const label = `Mark as ${isNew ? 'read' : 'unread'}`;

  const change = (isRead: boolean) => {
    if (!isBusy) mark.mutate({ id: notice.id, isRead });
  };

  function press(event: KeyboardEvent) {
    if (event.key.toLowerCase() !== 'r' || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (!event.repeat) change(isNew);
  }

  function follow(event: MouseEvent, link: string) {
    if (isNew) change(true);
    // The browser opens it in a new tab by itself.
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.push(link);
  }

  const head = {
    ...readKeys,
    'aria-describedby': `${textId} ${hintId}`,
    onKeyDown: press,
    className: cn(
      'text-left wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset',
      isNew && 'font-semibold',
    ),
  };
  const title = (
    <>
      {isNew && <span className="sr-only">New: </span>}
      {notice.title}
    </>
  );

  return (
    <li
      aria-busy={isBusy}
      className={cn(
        'relative flex items-start gap-3 rounded-lg px-3 py-3 hover:bg-accent/40 sm:px-4',
        isNew && 'bg-card',
      )}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {link === null ? (
            <button type="button" {...head} onClick={() => change(isNew)}>
              {title}
            </button>
          ) : (
            <a {...head} href={link} onClick={(event) => follow(event, link)}>
              {title}
            </a>
          )}
          {isNew && <Badge aria-hidden>New</Badge>}
        </div>
        <p id={textId} className="wrap-anywhere">
          <NoticeWords text={notice.text} />
        </p>
        <p className="text-xs text-muted-foreground">
          <time dateTime={notice.createdAt}>{moment.format(new Date(notice.createdAt))}</time>
          {isBusy && <span role="status"> Saving…</span>}
        </p>
      </div>
      <Button
        variant="ghost"
        size="icon-lg"
        className="relative z-10 max-md:size-11"
        tabIndex={-1}
        aria-label={`${label}: ${notice.title}`}
        title={label}
        aria-disabled={isBusy}
        onClick={() => change(isNew)}
      >
        {isNew ? <MailOpen aria-hidden /> : <Mail aria-hidden />}
      </Button>
    </li>
  );
}

/** Amounts and dates are written like everywhere else, and so is a hidden amount. */
function NoticeWords({ text }: { text: NoticeText }) {
  return text.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: what a notice says never changes
    <Fragment key={index}>
      {typeof part === 'string' ? (
        part
      ) : 'date' in part ? (
        formatDate(part.date)
      ) : (
        <Money amount={part.amount} currency={part.currency} />
      )}
    </Fragment>
  ));
}
