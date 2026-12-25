import { createFileRoute } from '@tanstack/react-router';
import { OverviewPage } from '@/web/features/overview/overview-page';

export const Route = createFileRoute('/')({ component: OverviewPage });
