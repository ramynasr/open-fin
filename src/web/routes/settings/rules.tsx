import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/settings/rules')({
  component: () => <PlaceholderPage section="/settings/rules" />,
});
