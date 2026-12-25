import { createFileRoute } from '@tanstack/react-router';
import { TagsPage } from '@/web/features/tags/tags-page';

export const Route = createFileRoute('/settings/tags')({ component: TagsPage });
