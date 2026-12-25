import { useSearch } from '@tanstack/react-router';
import { PageShell } from '@/web/components/page-shell';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/web/components/ui/tabs';
import { useCalendarSearch } from './calendar-search';
import { MonthTab } from './month-tab';
import { ProjectionTab } from './projection-tab';

export function CalendarPage() {
  const search = useSearch({ from: '/calendar' });
  const change = useCalendarSearch();
  return (
    <PageShell
      title="Calendar"
      description="What is known to come, and what it leaves in your accounts."
    >
      <Tabs
        value={search.view ?? 'projection'}
        onValueChange={(view) =>
          change({
            view: view === 'month' ? 'month' : undefined,
            ...{ day: undefined, currency: undefined },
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
        <TabsContent value="projection">
          <ProjectionTab search={search} onChange={change} />
        </TabsContent>
        <TabsContent value="month">
          <MonthTab search={search} onChange={change} />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}
