import { createFileRoute } from '@tanstack/react-router';
import { TrackerPage } from '@/web/features/trackers/tracker-page';
import { trackerSearch } from '@/web/features/trackers/tracker-search';

export const Route = createFileRoute('/trackers/$trackerId')({
  validateSearch: trackerSearch,
  component: function TrackerRoute() {
    const { trackerId } = Route.useParams();
    return <TrackerPage key={trackerId} trackerId={trackerId} />;
  },
});
