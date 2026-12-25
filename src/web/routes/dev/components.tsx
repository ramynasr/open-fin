import { createFileRoute, notFound } from '@tanstack/react-router';
import { lazy } from 'react';
import { filterSearch } from '@/shared/filters';
import { ownSearch } from '@/web/lib/search-params';

// The build replaces `import.meta.env.DEV` with false, which leaves the gallery out of it.
const Gallery = import.meta.env.DEV
  ? lazy(() => import('@/web/features/dev-gallery/gallery'))
  : () => null;

const gallerySearch = ownSearch({ parts: ['yes', 'no'] });

export const Route = createFileRoute('/dev/components')({
  validateSearch: (search) => ({ ...filterSearch(search), ...gallerySearch(search) }),
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: Gallery,
});
