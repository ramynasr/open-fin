import { filterParamNames, filterSearch, unreadableParams } from '@/shared/filters';
import { idSchema } from '@/shared/ids';
import { registerViews, sortKeys, sortOrders } from '@/shared/transactions';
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

/** The search params of the register, which its sheet for paper has as well. */
export const registerSearch = (
  search: Record<string, unknown>,
  // `ignored` is optional, so that a link to the register does not have to give it.
): ReturnType<typeof ownParams> & { ignored?: string | undefined } => ({
  ...filterSearch(search),
  ...ownParams(search),
  ignored: ignoredParams(search),
});
