import { createFileRoute } from '@tanstack/react-router';
import { PlaceholderPage } from '@/web/components/placeholder-page';

export const Route = createFileRoute('/transactions')({
  component: () => <PlaceholderPage section="/transactions" />,
});
