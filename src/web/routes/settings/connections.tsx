import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/settings/connections')({
  component: () => <PlaceholderPage section="/settings/connections" />,
});
