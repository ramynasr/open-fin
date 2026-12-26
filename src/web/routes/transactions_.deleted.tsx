import { createFileRoute } from '@tanstack/react-router';
import { BinPage } from '@/web/features/transactions/bin-page';

export const Route = createFileRoute('/transactions_/deleted')({ component: BinPage });
