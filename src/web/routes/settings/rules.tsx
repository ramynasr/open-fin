import { createFileRoute } from '@tanstack/react-router';
import { idSchema } from '@/shared/ids';
import { RulesPage } from '@/web/features/rules/rules-page';
import { ownSearch } from '@/web/lib/search-params';

export const Route = createFileRoute('/settings/rules')({
  /** `rule` opens the form of that rule. */
  validateSearch: ownSearch({ rule: (text) => idSchema.safeParse(text).success }),
  component: RulesPage,
});
