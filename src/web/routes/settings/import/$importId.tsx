import { createFileRoute } from '@tanstack/react-router';
import { ImportPage } from '@/web/features/imports/import-page';

export const Route = createFileRoute('/settings/import/$importId')({
  component: function ImportRoute() {
    const { importId } = Route.useParams();
    return <ImportPage key={importId} importId={importId} />;
  },
});
