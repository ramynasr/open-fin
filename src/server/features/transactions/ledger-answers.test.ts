import { createHash } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { sortKeys, sortOrders } from '../../../shared/transactions.ts';
import { type LedgerFilter, ledgerLines, matchedTransactions } from '../../lib/ledger.ts';
import { quick } from '../../lib/test-mode.ts';
import { createTestDb } from '../../lib/testing.ts';
import { fillLedger } from '../../lib/testing-ledger.ts';
import { listTransactions, recentTransactions, totalTransactions } from './read.ts';

/**
 * What the ledger and the register answer on made-up records, against `ledger-answers.txt`. That file was
 * written by the queries before they were made to use the indexes (#238, #239), so faster queries have to
 * give the very same rows. `vitest -u` writes it again: do so only when the answers are meant to change.
 */
let db: ReturnType<typeof createTestDb>;
beforeAll(() => {
  db = createTestDb();
  fillLedger(db, 4000);
});

const dates = (from: string, to: string) => ({ from, to });
const march = dates('2025-03-01', '2025-03-31');
const year = dates('2024-01-01', '2024-12-31');

type Asked = Omit<LedgerFilter, 'scope' | 'toReview' | 'transactionIds'>;
const filters: Record<string, Asked> = {
  everything: {},
  'a month': march,
  'a year': year,
  'a day': dates('2024-07-01', '2024-07-01'),
  'from a day': { from: '2026-02-01' },
  'up to a day': { to: '2023-02-15' },
  'no days at all': dates('2025-03-31', '2025-03-01'),
  'days without records': dates('2019-01-01', '2019-12-31'),
  'an account': { accountIds: ['everyday'] },
  'a month of an account': { accountIds: ['everyday'], ...march },
  'a year of an account in dollars': { accountIds: ['dollars'], ...year },
  'two accounts': { accountIds: ['card', 'savings'] },
  'a month of two accounts': { accountIds: ['card', 'dollars'], ...march },
  'an account that is not there': { accountIds: ['gone'] },
  'all but one account': { accountIds: ['everyday'], exclude: ['accounts'] },
  'a month without an account': { except: { accountIds: ['everyday'] }, ...march },
  'an account in and out': { accountIds: ['card'], except: { accountIds: ['card'] } },
  'an excluded account': { accountIds: ['shared', 'side'] },
  'an empty list': { accountIds: [], categoryIds: [], exclude: ['accounts'] },
  'a category': { categoryIds: ['food'] },
  'only the category itself': { ownCategoryIds: ['food'] },
  'no category': { uncategorised: true },
  'a category of an account in a year': {
    ...{ categoryIds: ['eating-out'], uncategorised: true, accountIds: ['everyday'], ...year },
  },
  'all but a category': { categoryIds: ['food'], exclude: ['categories'] },
  'a category but not one under it': {
    ...{ categoryIds: ['food'], except: { categoryIds: ['coffee'], uncategorised: true } },
  },
  'a tag': { tagIds: ['trip'] },
  'a tag or none, in a month': { tagIds: ['work'], untagged: true, ...march },
  'all but a tag': { tagIds: ['trip'], exclude: ['tags'] },
  'a payee': { payeeIds: ['payee-3'] },
  'a payee or none, of an account': { payeeIds: ['payee-3'], noPayee: true, accountIds: ['card'] },
  'all but some payees': { payeeIds: ['payee-3', 'payee-4'], exclude: ['payees'] },
  'text in a payee': { text: 'epicerie 1' },
  'text in the notes, of an account': { text: 'ROBIN', accountIds: ['everyday'] },
  'sizes of amount': { minAmount: 2000, maxAmount: 5000 },
  'any size, in a month': { minAmount: 0, ...march },
  'money in': { direction: 'in' },
  'money out of an account': { direction: 'out', accountIds: ['card'] },
  pending: { status: 'pending' },
  'pending in an account': { status: 'pending', accountIds: ['everyday'] },
  'cleared in a month': { status: 'cleared', ...march },
  'not reviewed': { reviewed: false },
  'reviewed, of an account in a month': { reviewed: true, accountIds: ['everyday'], ...march },
  flagged: { flagged: true },
  'no flag, in a month': { flagged: false, ...march },
  'with files': { hasFiles: true },
  'without files, in a month': { hasFiles: false, ...march },
  transfers: { kinds: ['transfer'] },
  'income and spending of a year': { kinds: ['income', 'expense'], ...year },
  'what counts as spending': { countsAs: 'expense' },
  'what counts as income in a year': { countsAs: 'income', ...year },
  'left out of the reports': { inReports: false },
  'in the reports, of an account': { inReports: true, accountIds: ['everyday'] },
};

const names = (...lines: string[]) => lines.flatMap((line) => line.split(' '));
/*
 * The fields that the recorded answers are made of, in the order they had. One that is added to a row
 * later is not among them, so that it leaves the answers as they are.
 */
const lineFields = names(
  'id parentId accountId currency date amount payeeId payeeName categoryId tagIds notes',
  'originalDescription status reviewed flag recurringOccurrenceId planSection inPlan inReports',
  'transactionId rootCategoryId categoryPath kind countsAs',
);
const matchedFields = names('id matchedAmount matchedIn matchedOut matchedPartIds');
/** With those of the parts and of the other side of a transfer, as the list is for every level. */
const rowFields = names(
  'id transactionId partId amount categoryId notes tagIds excludeFromPlan excludeFromReports',
  'derivedExclusions transfer accountId mirrorsAmount currency date payeeId payeeName',
  'originalDescription status reviewed flag recurringOccurrenceId files parts matchedAmount',
  'matchedPartIds balance',
);

/** Says how many rows there are and what is in these fields of them, in this order. */
const tell = (rows: unknown[], fields: string[]) =>
  `${rows.length} rows, ${createHash('sha256').update(JSON.stringify(rows, fields)).digest('hex').slice(0, 16)}`;

/** The subquery promises no order, neither of its rows nor of the parts in one. */
function readMatched(filter: LedgerFilter) {
  const rows = db.select().from(matchedTransactions(db, filter)).all();
  for (const row of rows) row.matchedPartIds.sort();
  return rows.toSorted((a, b) => (a.id < b.id ? -1 : 1));
}

type Listed = Parameters<typeof listTransactions>[1];

/** Pages one after another as the register loads them, up to `most`. */
function readPages(
  filter: Listed,
  by: Pick<Parameters<typeof listTransactions>[2], 'sort' | 'order' | 'limit'>,
  most = Number.POSITIVE_INFINITY,
) {
  const items: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = listTransactions(db, filter, { ...by, cursor });
    for (const row of page.items) row.matchedPartIds?.sort();
    // With the cursor, which the web app may still hold from an earlier version.
    items.push(...page.items, page.nextCursor);
    cursor = page.nextCursor ?? undefined;
    pages += 1;
  } while (cursor && pages < most);
  return items;
}

const listed = ({ from, to, ...filter }: Asked): Listed => ({
  ...filter,
  ...((from || to) && {
    dates: { kind: 'fixed', from: from ?? '1900-01-01', to: to ?? '2100-12-31' },
  }),
});

/** It asks for hundreds of answers, which takes a slow machine most of the usual limit. */
const patience = 120_000;

it('gives the same lines, transactions, pages and totals as before', {
  timeout: patience,
  skip: quick,
}, async () => {
  const answers: string[] = [];
  const note = (what: string, answer: string) => answers.push(`${what}: ${answer}`);

  for (const [name, filter] of Object.entries(filters)) {
    for (const scope of ['all', 'reports', 'plan'] as const) {
      note(`${name} | lines, ${scope}`, tell(ledgerLines(db, { ...filter, scope }), lineFields));
      note(
        `${name} | transactions, ${scope}`,
        tell(readMatched({ ...filter, scope }), matchedFields),
      );
    }
    for (const view of [undefined, 'review'] as const) {
      const shown = { ...listed(filter), view };
      const { count, partly, currencies } = totalTransactions(db, shown);
      const sums = currencies.map((sum) => `${sum.currency} ${sum.in} ${sum.out} = ${sum.net}`);
      note(`${name} | totals, ${view ?? 'all'}`, `${count}, ${partly} partly, ${sums.join(', ')}`);
      for (const order of sortOrders) {
        const pages = readPages(shown, { sort: 'date', order, limit: 500 });
        note(`${name} | pages by date ${order}, ${view ?? 'all'}`, tell(pages, rowFields));
      }
    }
    for (const sort of sortKeys) {
      for (const order of sortOrders) {
        const pages = readPages(listed(filter), { sort, order, limit: 7 }, 6);
        note(`${name} | first pages by ${sort} ${order}`, tell(pages, rowFields));
      }
    }
  }

  const some = db
    .select()
    .from(matchedTransactions(db, { scope: 'all', ...march }))
    .all()
    .flatMap(({ id, matchedPartIds }) => (matchedPartIds.length > 1 ? matchedPartIds[0] : id))
    .filter((id) => id !== undefined);
  for (const transactionIds of [some, some.slice(0, 1), []]) {
    const filter = { scope: 'all', transactionIds } as const;
    note(`${transactionIds.length} ids | lines`, tell(ledgerLines(db, filter), lineFields));
    note(`${transactionIds.length} ids | transactions`, tell(readMatched(filter), matchedFields));
  }
  note('recent', tell([recentTransactions(db).items], rowFields));

  await expect(`${answers.join('\n')}\n`).toMatchFileSnapshot('./ledger-answers.txt');
});
