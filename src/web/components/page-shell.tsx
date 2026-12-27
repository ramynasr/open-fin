import type { ReactNode } from 'react';
import { RefreshNotices } from './figures';

interface PageShellProps {
  title: string;
  description?: string;
  /** Buttons for the whole page, shown beside the title. */
  actions?: ReactNode;
  children: ReactNode;
}

export function PageShell({ title, description, actions, children }: PageShellProps) {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-5 md:px-8 md:py-7">
      <title>{`${title} – Open Fin`}</title>
      <header className="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl leading-tight">{title}</h1>
          {description && <p className="max-w-prose text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <RefreshNotices>{children}</RefreshNotices>
    </div>
  );
}
