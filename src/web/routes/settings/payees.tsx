import { createFileRoute } from '@tanstack/react-router';
import { PayeesPage } from '@/web/features/payees/payees-page';

export const Route = createFileRoute('/settings/payees')({ component: PayeesPage });
