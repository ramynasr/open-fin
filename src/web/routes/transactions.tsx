import { createFileRoute } from '@tanstack/react-router';
import { filterParamNames, filterSearch, unreadableParams } from '@/shared/filters';
import { idSchema } from '@/shared/ids';
import { registerViews, sortKeys, sortOrders } from '@/shared/transactions';
import { TransactionsPage } from '@/web/features/transactions/transactions-page';
import { ownSearch } from '@/web/lib/search-params';

const ownParams = ownSearch({
  view: registerViews,
  sort: sortKeys,
  order: sortOrders,
  /** A transaction to open right away, for links from elsewhere. */
  open: (text) => idSchema.safeParse(text).success,
});

/**
 * The parts of a link that could not be read, joined with dots. The router takes them out of the URL,
 * so their names stay there for the page to say it, until the part is there again and can be read.
 */
function ignoredParams(search: Record<string, unknown>): string | undefined {
  const known = String(search.ignored ?? '')
    .split('.')
    .filter((name) => filterParamNames.includes(name) && search[name] === undefined);
  return [...new Set([...unreadableParams(search), ...known])].join('.') || undefined;
}

export const Route = createFileRoute('/transactions')({
  // `ignored` is optional, so that a link to the register does not have to give it.
  validateSearch: (search): ReturnType<typeof ownParams> & { ignored?: string | undefined } => ({
    ...filterSearch(search),
    ...ownParams(search),
    ignored: ignoredParams(search),
  }),
  component: TransactionsPage,
});
