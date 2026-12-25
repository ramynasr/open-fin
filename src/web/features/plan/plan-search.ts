import { useNavigate } from '@tanstack/react-router';
import { monthKey } from '@/shared/dates';
import { currencies } from '@/shared/money';
import { type PlanDrill, planSections } from '@/shared/plan';
import { ownSearch } from '@/web/lib/search-params';

const drillSections = [...planSections, 'average'] as const satisfies PlanDrill['section'][];

export const planSearch = ownSearch({
  /** Without it, the month the server is in. */
  month: (text) => monthKey.safeParse(text).success,
  /** Without it, the one the server puts first. */
  currency: currencies,
  /** The figure whose lines are open beside the page. */
  open: drillSections,
  key: (text) => text.length > 0,
});
export type PlanSearch = ReturnType<typeof planSearch>;

/** Changes some search params of the page and keeps the rest, and the place on the page. */
export function usePlanSearch() {
  const navigate = useNavigate({ from: '/plan' });
  return (changes: Partial<PlanSearch>) =>
    void navigate({ search: (previous) => ({ ...previous, ...changes }), resetScroll: false });
}
export const noDrill = { open: undefined, key: undefined };
