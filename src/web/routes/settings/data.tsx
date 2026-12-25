import { createFileRoute } from '@tanstack/react-router';
import { DataPage } from '@/web/features/data/data-page';

export const Route = createFileRoute('/settings/data')({ component: DataPage });
