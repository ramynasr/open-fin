import { createFileRoute } from '@tanstack/react-router';
import { RefundsPage } from '@/web/features/refunds/refunds-page';

export const Route = createFileRoute('/calendar_/refunds')({ component: RefundsPage });
