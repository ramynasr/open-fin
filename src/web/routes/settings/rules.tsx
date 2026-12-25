import { createFileRoute } from '@tanstack/react-router';
import { idSchema } from '@/shared/ids';
import { RulesPage } from '@/web/features/rules/rules-page';
import { ownSearch } from '@/web/lib/search-params';

const isId = (text: string) => idSchema.safeParse(text).success;

export const Route = createFileRoute('/settings/rules')({
  /** `rule` opens the form of that rule, and `like` that of a new one like a transaction. */
  validateSearch: ownSearch({ rule: isId, like: isId }),
  component: RulesPage,
});
