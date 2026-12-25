import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/settings/data')({
  component: () => <PlaceholderPage section="/settings/data" />,
});
