import { createFileRoute } from '@tanstack/react-router';
import { InstallPage } from '@/web/features/install/install-page';

export const Route = createFileRoute('/settings/install')({ component: InstallPage });
