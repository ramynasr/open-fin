import { createFileRoute, notFound } from '@tanstack/react-router';
import { lazy } from 'react';
import { filterSearch } from '@/shared/filters';

// The build replaces `import.meta.env.DEV` with false, which leaves the gallery out of it.
const Gallery = import.meta.env.DEV
  ? lazy(() => import('@/web/features/dev-gallery/gallery'))
  : () => null;

export const Route = createFileRoute('/dev/components')({
  validateSearch: filterSearch,
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: Gallery,
});
