import { createFileRoute } from '@tanstack/react-router';
import { DetailPage } from '@/web/features/reports/detail-page';
import { detailSearch } from '@/web/features/reports/detail-search';

export const Route = createFileRoute('/reports/$by/$key')({
  validateSearch: detailSearch,
  component: function DetailRoute() {
    const { by, key } = Route.useParams();
    return <DetailPage key={`${by}/${key}`} by={by} detailKey={key} />;
  },
});
