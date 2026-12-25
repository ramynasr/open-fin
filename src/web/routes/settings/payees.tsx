import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/settings/payees')({
  component: () => <PlaceholderPage section="/settings/payees" />,
});
