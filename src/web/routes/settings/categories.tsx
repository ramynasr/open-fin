import { createFileRoute } from '@tanstack/react-router';
import { CategoriesPage } from '@/web/features/categories/categories-page';

export const Route = createFileRoute('/settings/categories')({ component: CategoriesPage });
