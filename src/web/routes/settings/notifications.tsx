import { createFileRoute } from '@tanstack/react-router';
import { NoticeSettingsPage } from '@/web/features/notifications/settings-page';

export const Route = createFileRoute('/settings/notifications')({ component: NoticeSettingsPage });
