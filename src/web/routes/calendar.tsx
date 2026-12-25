import { createFileRoute } from '@tanstack/react-router';
import { CalendarPage } from '@/web/features/calendar/calendar-page';
import { calendarSearch } from '@/web/features/calendar/calendar-search';

export const Route = createFileRoute('/calendar')({
  validateSearch: calendarSearch,
  component: CalendarPage,
});
