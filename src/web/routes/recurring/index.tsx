import { createFileRoute } from '@tanstack/react-router';
import { RecurringPage, reaches } from '@/web/features/recurring/recurring-page';
import { ownSearch } from '@/web/lib/search-params';

export const Route = createFileRoute('/recurring/')({
  validateSearch: ownSearch({ view: ['series', 'found'], days: reaches }),
  component: RecurringPage,
});
