import { createHash } from 'node:crypto';
import { addDays, type DateRange } from '../../../shared/dates.ts';
import type { Proposal, RowNote } from '../../../shared/imports.ts';
import { foldText } from '../../../shared/names.ts';

/** A readable row on its way in, with its account known. */
export interface Incoming {
  line: number;
  accountId: string;
  date: string;
  amount: number;
  externalId: string | null;
  pending: boolean;
  /** The bank's text. */
  text: string | null;
  /** See `contentKey`. */
  key: string;
}

/** A transaction that a row could be the same as. */
export interface Stored {
  id: string;
  accountId: string;
  date: string;
  amount: number;
  payeeName: string | null;
  text: string | null;
  pending: boolean;
  deleted: boolean;
  /** Entered by the owner and not matched with a bank's row yet. */
  byHand: boolean;
  hasParts: boolean;
  isLinked: boolean;
  /** `<account>|<id>`, of the source the rows come from. */
  externalIds: string[];
  fingerprints: string[];
}

export interface Tombstone {
  id?: string;
  accountId: string;
  externalId?: string | null;
  fingerprint?: string | null;
}

export interface Known {
  stored: Stored[];
  tombstones: Tombstone[];
  /** The days the source covers, by account, when they are more than those of its rows. */
  periods: Map<string, DateRange>;
  idsUnstable: boolean;
}

export interface Verdict {
  proposal: Exclude<Proposal, 'invalid'>;
  existing: Stored | null;
  notes: RowNote[];
  /** What says that the row was deleted, when the transaction itself is gone. */
  tombstone?: Tombstone;
}

/** What makes two rows the same when there is no id: account, day, amount and text. */
export function contentKey(row: {
  accountId: string;
  date: string;
  amount: number;
  description: string | null;
}): string {
  const text = foldText(row.description ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const content = JSON.stringify([row.accountId, row.date, row.amount, text]);
  return createHash('sha256').update(content).digest('hex').slice(0, keyLength);
}

export const keyLength = 32;
/** The stored form of a content key says how many equal rows came before: `<key>:<count>`. */
export const keyOf = (fingerprint: string) => fingerprint.slice(0, keyLength);
export const occurrenceOf = (fingerprint: string) => Number(fingerprint.slice(keyLength + 1));

const dayMs = 86_400_000;
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / dayMs;
export const matchDays = 7;
/** Two sources may date a transaction by the day it was made and the day it posted. */
const otherSourceDays = 3;

const wordsOf = (...texts: (string | null)[]) =>
  new Set(
    foldText(texts.join(' '))
      .split(/[^a-z]+/)
      .filter((word) => word.length > 2),
  );

/** Whether most words of the shorter text are in the other one. */
function sharesWords(a: Set<string>, b: Set<string>) {
  const smaller = Math.min(a.size, b.size);
  return smaller > 0 && [...a].filter((word) => b.has(word)).length / smaller >= 0.6;
}

/**
 * Says of each row what it is, in the order given. Every existing transaction is claimed by one row
 * at most. The steps, each for the rows the ones before left over:
 *
 * 1. the bank's id;
 * 2. the content, counting repeats;
 * 3. the same amount near the same day: among rows entered by hand, pending ones, and those from
 *    another kind of source within the days this one covers;
 * 4. a pending row of the same payee, whose amount changed when it posted.
 */
export function compareRows(rows: Incoming[], known: Known): Verdict[] {
  const verdicts = new Map<Incoming, Verdict>();
  const claimed = new Set<Stored>();
  const distrusted = new Set<Incoming>();

  const settle = (row: Incoming, existing: Stored) => {
    claimed.add(existing);
    const notes: RowNote[] = distrusted.has(row) ? ['id_repeated'] : [];
    const isPosting = existing.pending && !row.pending;
    let proposal: Verdict['proposal'] = 'duplicate';
    if (existing.deleted) proposal = 'deleted';
    else if (isPosting || existing.byHand || !isKnown(row, existing)) proposal = 'match';
    if (proposal === 'match' && existing.amount !== row.amount) {
      const reason = existing.hasParts
        ? 'split'
        : existing.isLinked
          ? 'transfer'
          : 'amount_changed';
      notes.unshift(reason);
    }
    verdicts.set(row, { proposal, existing, notes });
  };
  const isKnown = (row: Incoming, existing: Stored) =>
    existing.externalIds.includes(`${row.accountId}|${row.externalId}`) ||
    existing.fingerprints.some((fingerprint) => keyOf(fingerprint) === row.key) ||
    (row.pending && existing.pending);
  const bury = (row: Incoming, tombstone: Tombstone) => {
    const notes: RowNote[] = distrusted.has(row) ? ['id_repeated'] : [];
    verdicts.set(row, { proposal: 'deleted', existing: null, notes, tombstone });
  };
  const open = () => rows.filter((row) => !verdicts.has(row));

  if (!known.idsUnstable) {
    const byId = new Map(known.stored.flatMap((item) => item.externalIds.map((id) => [id, item])));
    const buried = new Map(
      known.tombstones.map((item) => [`${item.accountId}|${item.externalId}`, item]),
    );
    const withId = rows.filter((row) => row.externalId !== null);
    const groups = Map.groupBy(withId, (row) => `${row.accountId}|${row.externalId}`);
    for (const [id, same] of groups) {
      const [row] = same;
      const existing = byId.get(id);
      const isOther = (row: Incoming) =>
        existing?.amount !== row.amount && daysBetween(existing?.date ?? '', row.date) > matchDays;
      const tombstone = buried.get(id);
      if (!row) continue;
      if (same.length > 1 || (existing && isOther(row)))
        for (const each of same) distrusted.add(each);
      else if (existing && !claimed.has(existing)) settle(row, existing);
      else if (tombstone) bury(row, tombstone);
    }
  }

  const prints = [
    ...known.stored.flatMap((item) =>
      item.fingerprints.map((print) => ({ print, item, tombstone: null })),
    ),
    ...known.tombstones.flatMap((tombstone) =>
      tombstone.fingerprint ? [{ print: tombstone.fingerprint, item: null, tombstone }] : [],
    ),
  ].sort((a, b) => occurrenceOf(a.print) - occurrenceOf(b.print));
  const byKey = Map.groupBy(prints, ({ print }) => keyOf(print));
  for (const row of open()) {
    const same = byKey.get(row.key) ?? [];
    // Two prints of one transaction count once.
    while (same[0]?.item && claimed.has(same[0].item)) same.shift();
    const first = same.shift();
    if (first?.item) settle(row, first.item);
    else if (first?.tombstone) bury(row, first.tombstone);
  }

  matchNearby(open(), { ...known, periods: coverage(rows, known) }, claimed, settle);
  matchChanged(open(), known, claimed, settle);
  return rows.map(
    (row) =>
      verdicts.get(row) ?? {
        proposal: 'new',
        existing: null,
        notes: distrusted.has(row) ? ['id_repeated'] : [],
      },
  );
}

/** The days of the source by account: those it says, and those of all its rows. */
function coverage(rows: Incoming[], known: Known): Known['periods'] {
  const periods = new Map(known.periods);
  for (const { accountId, date } of rows) {
    const { from, to } = periods.get(accountId) ?? { from: date, to: date };
    if (date < from) periods.set(accountId, { from: date, to });
    else if (date > to || !periods.has(accountId)) periods.set(accountId, { from, to: date });
  }
  return periods;
}

type Settle = (row: Incoming, existing: Stored) => void;

function matchNearby(rows: Incoming[], known: Known, claimed: Set<Stored>, settle: Settle) {
  const free = known.stored.filter((item) => !item.deleted && !claimed.has(item));
  const byDay = Map.groupBy(free, (item) => `${item.accountId}|${item.amount}|${item.date}`);

  const canBe = (row: Incoming, item: Stored, days: number, alike: () => boolean) => {
    if (item.byHand) return true;
    if (item.pending) return !row.pending || alike();
    const { from, to } = known.periods.get(row.accountId) ?? { from: '', to: '' };
    const hasOtherId = row.externalId !== null && !known.idsUnstable && item.externalIds.length > 0;
    return days <= otherSourceDays && !hasOtherId && item.date >= from && item.date <= to;
  };

  const pairs: { row: Incoming; item: Stored; days: number; alike: boolean }[] = [];
  for (const row of rows) {
    const rowWords = wordsOf(row.text);
    let count = 0;
    // The nearest days first. A few are enough: each transaction is claimed once.
    for (let days = 0; days <= matchDays && count < 20; days++) {
      const dates = days ? [addDays(row.date, -days), addDays(row.date, days)] : [row.date];
      for (const date of dates) {
        const items = byDay.get(`${row.accountId}|${row.amount}|${date}`) ?? [];
        for (const item of items.slice(0, 20)) {
          const alike = sharesWords(rowWords, wordsOf(item.payeeName, item.text));
          if (!canBe(row, item, days, () => alike)) continue;
          pairs.push({ row, item, days, alike });
          count++;
        }
      }
    }
  }
  pairs.sort((a, b) => Number(b.alike) - Number(a.alike) || a.days - b.days);
  const done = new Set<Incoming>();
  for (const { row, item } of pairs) {
    if (done.has(row) || claimed.has(item)) continue;
    done.add(row);
    settle(row, item);
  }
}

/** A tip or a deposit changes the amount between the day a card is used and the day it posts. */
function matchChanged(rows: Incoming[], known: Known, claimed: Set<Stored>, settle: Settle) {
  const waiting = known.stored
    .filter((item) => item.pending && !item.deleted && !claimed.has(item))
    .map((item) => ({ item, words: wordsOf(item.payeeName, item.text) }));
  if (waiting.length === 0) return;
  for (const row of rows) {
    if (row.pending) continue;
    const rowWords = wordsOf(row.text);
    const [nearest] = waiting
      .filter(
        ({ item, words }) =>
          !claimed.has(item) &&
          item.accountId === row.accountId &&
          Math.sign(item.amount) === Math.sign(row.amount) &&
          daysBetween(item.date, row.date) <= matchDays &&
          sharesWords(rowWords, words),
      )
      .sort((a, b) => daysBetween(a.item.date, row.date) - daysBetween(b.item.date, row.date));
    if (nearest) settle(row, nearest.item);
  }
}
