import { createFileRoute } from '@tanstack/react-router';
import { GoalsPage } from '@/web/features/goals/goals-page';

export const Route = createFileRoute('/goals/')({ component: GoalsPage });
