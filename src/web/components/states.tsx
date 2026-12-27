import { type LucideIcon, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/web/components/ui/button';
import { Skeleton } from '@/web/components/ui/skeleton';
import { ApiError } from '@/web/lib/api';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  /** The button or link that gets the person out of this state. */
  action?: ReactNode;
}

export function EmptyState({ icon: Icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-dashed border-input/60 px-5 py-8 sm:px-8 sm:py-12">
      <Icon aria-hidden className="size-6 text-muted-foreground" strokeWidth={1.75} />
      <div className="space-y-1">
        <h2 className="text-base">{title}</h2>
        <p className="max-w-prose text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function LoadingState({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      {['w-1/3', 'w-full', 'w-full', 'w-4/5'].map((width, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list that never reorders
        <Skeleton key={index} className={`h-6 ${width}`} />
      ))}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  description?: string;
  /** What went wrong. The server's own reason is shown instead of the advice, when it gave one. */
  error?: Error | null;
  onRetry?: () => void;
}

export function ErrorState({
  title = 'This page could not load',
  error,
  description = error instanceof ApiError && error.status !== 0
    ? error.message
    : 'Check that the Open Fin server is running, then try again.',
  onRetry,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-destructive/50 bg-card px-5 py-6 sm:px-8"
    >
      <TriangleAlert aria-hidden className="size-6 text-destructive" strokeWidth={1.75} />
      <div className="space-y-1">
        <h2 className="text-base">{title}</h2>
        <p className="max-w-prose text-muted-foreground">{description}</p>
      </div>
      {onRetry && (
        <Button variant="outline" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}
