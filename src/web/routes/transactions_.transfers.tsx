import { createFileRoute } from '@tanstack/react-router';
import { TransfersPage } from '@/web/features/transfers/transfers-page';

export const Route = createFileRoute('/transactions_/transfers')({ component: TransfersPage });
