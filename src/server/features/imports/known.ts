import { and, eq, isNull, or, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import {
  accounts,
  importTombstones,
  payees,
  transactionExternalIds,
  transactions,
} from '../../../db/schema/index.ts';
import { addDays } from '../../../shared/dates.ts';
import { inIds } from '../../lib/in-ids.ts';
import { readLinked } from '../transactions/links.ts';
import { type Incoming, keyLength, matchDays, type Stored, type Tombstone } from './dedupe.ts';
import { formerSource, ownSource } from './own.ts';

/**
 * Further content keys of a transaction are kept with its external ids, under this source, so that
 * a file from before a pending row posted is still recognised.
 */
export const contentSource = 'content';

/** Whether a column holds a stored content key of one of these contents. */
export const hasContent = (column: SQLWrapper, keys: Iterable<string>) =>
  inIds(sql`substr(${column}, 1, ${keyLength})`, keys);

/** The transaction that a tombstone is about. */
export const removedRow = sql<string>`coalesce(${importTombstones.rowId}, ${importTombstones.id})`;

const parseList = (text: string): string[] => JSON.parse(text);

/** Everything the rows could be the same as: by id, by content, and around their days, and the given transactions. */
export function loadKnown(
  db: Db,
  rows: Incoming[],
  idSource: string,
  transactionIds: string[] = [],
): { stored: Stored[]; tombstones: Tombstone[]; currencies: Map<string, string> } {
  if (rows.length === 0) return { stored: [], tombstones: [], currencies: new Map() };
  const accountIds = [...new Set(rows.map((row) => row.accountId))];
  const own = db.select().from(accounts).where(inIds(accounts.id, accountIds)).all();
  const currencies = new Map(own.map(({ id, currency }) => [id, currency]));
  const externalIds = rows.flatMap(({ externalId }) => externalId ?? []);
  const keys = [...new Set(rows.map((row) => row.key))];
  const days = rows.map((row) => row.date).sort();
  const [from, to] = [
    addDays(days[0] as string, -matchDays),
    addDays(days.at(-1) as string, matchDays),
  ];

  const known = transactionExternalIds;
  const hasKey = (column: SQLWrapper) => hasContent(column, keys);
  // An id of the app itself is of one transaction in any account, and can be of one that is here. A content
  // key names its own account, which one that moved since is not in.
  const isOwn = idSource === ownSource;
  const ofSource = (source: string, match: SQL) =>
    sql`${transactions.id} in (select ${known.transactionId} from ${known} where ${and(
      isOwn || source === contentSource ? undefined : inIds(known.accountId, accountIds),
      eq(known.source, source),
      match,
    )})`;
  const listOf = (value: SQL, source: string) =>
    sql`(select json_group_array(${value}) from ${known} where ${known.transactionId} = ${transactions.id} and ${known.source} = ${source})`.mapWith(
      parseList,
    );
  // A row that had moved to another account by the time it went still has its content.
  const isFound = db
    .select({ id: removedRow })
    .from(importTombstones)
    .where(
      or(
        inIds(importTombstones.accountId, accountIds),
        hasKey(importTombstones.fingerprint),
        isOwn ? inIds(removedRow, externalIds) : undefined,
        isOwn ? inIds(importTombstones.externalId, externalIds) : undefined,
      ),
    );
  const facts = db.select().from(importTombstones).where(sql`${removedRow} in ${isFound}`).all();
  const exists = (rest: SQL) => sql`exists (select 1 from ${rest})`.mapWith(Boolean);
  const { id, accountId, date, amount, originalDescription, status, deletedAt } = transactions;
  const { importBatchId, fingerprint } = transactions;
  const found = db
    .select({
      ...{ id, accountId, date, amount, status, deletedAt, importBatchId, fingerprint },
      currency: accounts.currency,
      text: originalDescription,
      payeeName: payees.name,
      hasIds: exists(sql`${known} where ${known.transactionId} = ${id}`),
      externalIds: listOf(sql`${known.accountId} || '|' || ${known.externalId}`, idSource),
      formerIds: listOf(sql`${known.externalId}`, formerSource),
      fingerprints: listOf(sql`${known.externalId}`, contentSource),
      hasParts: exists(
        sql`${transactions} as part where part.parent_id = ${id} and part.deleted_at is null`,
      ),
    })
    .from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(payees, eq(payees.id, transactions.payeeId))
    .where(
      and(
        isNull(transactions.parentId),
        or(
          and(inIds(accountId, accountIds), sql`${date} between ${from} and ${to}`),
          ofSource(idSource, inIds(known.externalId, externalIds)),
          isOwn ? ofSource(formerSource, inIds(known.externalId, externalIds)) : undefined,
          ofSource(contentSource, hasKey(known.externalId)),
          hasKey(fingerprint),
          isOwn ? inIds(id, externalIds) : undefined,
          sql`${id} in ${isFound}`,
          transactionIds.length > 0 ? inIds(id, transactionIds) : undefined,
        ),
      ),
    )
    .orderBy(date, id)
    .all();
  const linked = readLinked(
    db,
    found.map((row) => row.id),
  );
  const here = found.map(
    ({ status, deletedAt, importBatchId, fingerprint, hasIds, fingerprints, ...row }): Stored => ({
      ...row,
      isLinked: linked.has(row.id),
      pending: status === 'pending',
      deleted: deletedAt !== null,
      byHand: !importBatchId && !hasIds && !fingerprint,
      fingerprints: fingerprint ? [fingerprint, ...fingerprints] : fingerprints,
    }),
  );
  const byRow = Map.groupBy(facts, ({ id, rowId }) => rowId ?? id);
  const tombstones = [...byRow].map(
    ([id, own]): Tombstone => ({
      id,
      externalIds: own.flatMap(({ accountId, source, externalId }) =>
        source === idSource && externalId ? [`${accountId}|${externalId}`] : [],
      ),
      formerIds: own.flatMap(({ source, externalId }) =>
        source === formerSource && externalId ? [externalId] : [],
      ),
      fingerprints: own.flatMap(({ fingerprint }) => fingerprint ?? []),
    }),
  );
  // One that stayed in the bin while an import was undone goes on being known by what that had for it.
  const remembered = new Map(tombstones.map((item) => [item.id, item]));
  const stored = here.map((row): Stored => {
    const { externalIds = [], formerIds = [], fingerprints = [] } = remembered.get(row.id) ?? {};
    remembered.delete(row.id);
    return {
      ...row,
      externalIds: [...row.externalIds, ...externalIds],
      formerIds: [...(row.formerIds ?? []), ...formerIds],
      fingerprints: [...row.fingerprints, ...fingerprints],
    };
  });
  return { stored, tombstones: [...remembered.values()], currencies };
}
