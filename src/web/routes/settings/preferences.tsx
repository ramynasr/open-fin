import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/settings/preferences')({
  component: () => <PlaceholderPage section="/settings/preferences" />,
});
