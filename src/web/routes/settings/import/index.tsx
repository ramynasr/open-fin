import { createFileRoute } from '@tanstack/react-router';
import { idSchema } from '@/shared/ids';
import { ImportsPage } from '@/web/features/imports/imports-page';
import { ownSearch } from '@/web/lib/search-params';

export const Route = createFileRoute('/settings/import/')({
  validateSearch: ownSearch({ account: (text) => idSchema.safeParse(text).success }),
  component: function ImportsRoute() {
    return <ImportsPage accountId={Route.useSearch().account} />;
  },
});
