import { Link, useSearch } from '@tanstack/react-router';
import { cn } from 'cn';
import { PageShell } from '@/web/components/page-shell';
import { buttonVariants } from '@/web/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/web/components/ui/tabs';
import { noDay, useCalendarSearch } from './calendar-search';
import { MonthTab } from './month-tab';
import { ProjectionTab } from './projection-tab';

export function CalendarPage() {
  const search = useSearch({ from: '/calendar' });
  const change = useCalendarSearch();
  return (
    <PageShell
      title="Calendar"
      description="What is known to come, and what it leaves in your accounts."
      actions={
        <Link to="/calendar/refunds" className={cn(buttonVariants({ variant: 'outline' }))}>
          Expected refunds
        </Link>
      }
    >
      <Tabs
        value={search.view ?? 'projection'}
        onValueChange={(view) =>
          change({
            view: view === 'month' ? 'month' : undefined,
            ...noDay,
          })
        }
        className="gap-6"
      >
        <TabsList>
          <TabsTrigger value="projection" className="px-3">
            Projected balance
          </TabsTrigger>
          <TabsTrigger value="month" className="px-3">
            Month
          </TabsTrigger>
        </TabsList>
        {/* What is in them can be reached for itself, so the panels are no stop of their own. */}
        <TabsContent value="projection" tabIndex={-1}>
          <ProjectionTab search={search} onChange={change} />
        </TabsContent>
        <TabsContent value="month" tabIndex={-1}>
          <MonthTab search={search} onChange={change} />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
