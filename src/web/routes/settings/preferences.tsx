import { createFileRoute } from '@tanstack/react-router';
import { PreferencesPage } from '@/web/features/data/preferences-page';

export const Route = createFileRoute('/settings/preferences')({ component: PreferencesPage });
