import { createFileRoute } from '@tanstack/react-router';
import { PasswordPage } from '@/web/features/access/password-page';

export const Route = createFileRoute('/settings/password')({ component: PasswordPage });
