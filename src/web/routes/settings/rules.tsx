import { createFileRoute } from '@tanstack/react-router';
import { RulesPage } from '@/web/features/rules/rules-page';

export const Route = createFileRoute('/settings/rules')({ component: RulesPage });
