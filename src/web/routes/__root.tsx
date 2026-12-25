import { createRootRoute, Link, Outlet } from '@tanstack/react-router';
import { Compass } from 'lucide-react';
import { AppShell } from '@/web/components/app-shell';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState } from '@/web/components/states';
import { buttonVariants } from '@/web/components/ui/button';

export const Route = createRootRoute({
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
  notFoundComponent: () => (
    <PageShell title="Page not found">
      <EmptyState
        icon={Compass}
        title="Nothing lives at this address"
        description="The link may be old or mistyped."
        action={
          <Link to="/" className={buttonVariants()}>
            Go to Overview
          </Link>
        }
      />
    </PageShell>
  ),
});
