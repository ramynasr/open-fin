import { isoDate, monthKey } from '@/shared/dates';
import { idSchema } from '@/shared/ids';
import { ownSearch } from '@/web/lib/search-params';

/** The figure whose lines are open beside the page of a tracker: one of these, or none. */
export const trackerSearch = ownSearch({
  /** One of the last twelve months. */
  month: (text) => monthKey.safeParse(text).success,
  /** This month up to and including a day. */
  until: (text) => isoDate.safeParse(text).success,
  /** One item this month. */
  item: (text) => idSchema.safeParse(text).success,
});
export type TrackerSearch = ReturnType<typeof trackerSearch>;
export const nothingOpen: TrackerSearch = { month: undefined, until: undefined, item: undefined };
