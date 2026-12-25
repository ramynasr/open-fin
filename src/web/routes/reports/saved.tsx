import { createFileRoute } from '@tanstack/react-router';
import { SavedReportsPage } from '@/web/features/reports/saved-reports-page';

export const Route = createFileRoute('/reports/saved')({ component: SavedReportsPage });
