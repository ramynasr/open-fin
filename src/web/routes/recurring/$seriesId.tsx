import { createFileRoute } from '@tanstack/react-router';
import { SeriesPage } from '@/web/features/recurring/series-page';

export const Route = createFileRoute('/recurring/$seriesId')({
  component: function SeriesRoute() {
    const { seriesId } = Route.useParams();
    return <SeriesPage key={seriesId} seriesId={seriesId} />;
  },
});
