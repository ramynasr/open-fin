import { createFileRoute } from '@tanstack/react-router';
import { TrackersPage } from '@/web/features/trackers/trackers-page';

export const Route = createFileRoute('/trackers/')({ component: TrackersPage });
