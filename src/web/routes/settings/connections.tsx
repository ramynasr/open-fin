import { createFileRoute } from '@tanstack/react-router';
import { ConnectionsPage } from '@/web/features/sync/connections-page';

export const Route = createFileRoute('/settings/connections')({ component: ConnectionsPage });
