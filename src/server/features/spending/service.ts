import type { Db } from '../../../db/client.ts';
import { today } from '../../../shared/dates.ts';
import { type Filter, toLedgerFilter } from '../../../shared/filters.ts';
import {
  buildSpending,
  type Spending,
  type SpendingRequest,
  spendingRange,
} from '../../../shared/spending.ts';
import { ledgerLines, recordsBegin } from '../../lib/ledger.ts';
import { readReference } from '../reference/service.ts';

/** The period, the ones before it and what it is compared with, all from one read of the ledger. */
export function readSpending(db: Db, query: SpendingRequest, filter: Filter): Spending {
  const on = today();
  const since = recordsBegin(db);
  const lines = ledgerLines(db, {
    ...toLedgerFilter({ ...filter, dates: undefined }, 'reports', on),
    ...spendingRange(query, on, since),
  });
  return buildSpending(lines, query, readReference(db, true), { on, since });
}
