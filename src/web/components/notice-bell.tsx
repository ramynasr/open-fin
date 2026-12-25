import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { Bell } from 'lucide-react';
import { buttonVariants } from '@/web/components/ui/button';
import { unreadQuery } from '@/web/features/notifications/queries';

/** The way to the notifications, with how many of them are unread. */
export function NoticeBell() {
  const { data, isError } = useQuery(unreadQuery);
  const count = data?.count ?? 0;
  const label = isError
    ? 'Notifications, the number of unread ones could not load'
    : `Notifications${count > 0 ? `, ${count} unread` : ''}`;
  const mark = isError ? '?' : count > 99 ? '99+' : count;
  return (
    <Link
      to="/notifications"
      aria-label={label}
      title={label}
      className={cn(
        buttonVariants({ variant: 'ghost', size: 'icon-lg' }),
        'relative max-md:size-11 data-[status=active]:bg-card',
      )}
    >
      <Bell aria-hidden />
      {mark !== 0 && (
        <span
          aria-hidden
          className="absolute top-0 right-0 min-w-4 rounded-full bg-primary px-1 text-center text-[0.625rem]/4 font-semibold text-primary-foreground tabular-nums max-md:top-1 max-md:right-0.5"
        >
          {mark}
        </span>
      )}
    </Link>
  );
}
