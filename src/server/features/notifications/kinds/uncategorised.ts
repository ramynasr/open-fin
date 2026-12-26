import { count } from 'drizzle-orm';
import { filterToParams } from '../../../../shared/filters.ts';
import { matchedTransactions } from '../../../lib/ledger.ts';
import { defineKind } from '../../../lib/notices.ts';

/** What the register shows behind the link, so that both have the same number. */
const filter = { uncategorised: true, reviewed: false };

export const uncategorised = defineKind({
  id: 'uncategorised',
  name: 'Transactions to sort',
  summary:
    'Many transactions have no category and are not reviewed. You hear it once, and again only after there were fewer.',
  tells: 'change',
  fields: {
    most: {
      type: 'number',
      label: 'More than',
      unit: 'transactions',
      unitOfOne: 'transaction',
      min: 0,
      max: 10_000,
      default: 25,
    },
  },
  look({ db, today, settings }) {
    const matched = matchedTransactions(db, { scope: 'all', ...filter });
    const total = db.select({ count: count() }).from(matched).get()?.count ?? 0;
    return [
      {
        subject: 'all',
        holds: total > settings.most,
        oncePer: today,
        title: `${total.toLocaleString('en-CA')} transactions to sort`,
        text: ['They have no category and are not reviewed yet.'],
        link: `/transactions?${new URLSearchParams(filterToParams(filter))}`,
      },
    ];
  },
});
