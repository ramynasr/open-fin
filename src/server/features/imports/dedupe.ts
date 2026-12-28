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
  /** Only some parts of a split, in the app's own export. */
  isPartial?: true | undefined;
}

/** A transaction that a row could be the same as. */
export interface Stored {
  id: string;
  accountId: string;
  /** That of the account it is in now. */
  currency?: string;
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
  /** The ids that it had here before it was gone and added again; see `formerSource`. */
  formerIds?: string[];
  fingerprints: string[];
}

/** All that is known of one transaction that is gone. */
export interface Tombstone {
  /** That of the transaction. */
  id: string;
  /** `<account>|<id>`, of the source the rows come from. */
  externalIds: string[];
  formerIds?: string[];
  fingerprints: string[];
}

export interface Known {
  stored: Stored[];
  tombstones: Tombstone[];
  /** The days the source covers, by account, when they are more than those of its rows. */
  periods: Map<string, DateRange>;
  idsUnstable: boolean;
  /** Accounts that can have the rows of a bank with the other sign, from before the owner changed it. */
  eitherSign?: string[];
  /** The currency of each account that the rows are for. */
  currencies?: Map<string, string>;
}

export interface Verdict {
  proposal: Exclude<Proposal, 'invalid'>;
  existing: Stored | null;
  notes: RowNote[];
  /** What says that the row was deleted, when the transaction itself is gone. */
  tombstone?: Tombstone;
  /** The bank used the id of a deleted transaction again, for something else. */
  isOther?: true;
  /** The transaction is in an account of another currency by now, so nothing of the row is for it. */
  inOtherCurrency?: true;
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

/** Whether both texts say something, and not the same. */
function saysOther(row: Pick<Incoming, 'text'>, { payeeName, text }: Stored) {
  const [own, other] = [row.text, text ?? payeeName].map((value) => foldText(value ?? '').trim());
  if (!own || !other || own === other) return false;
  return !sharesWords(wordsOf(row.text), wordsOf(payeeName, text));
}

/** Whether the day or the text says that a row is something else. */
export const isElsewhere = (row: Pick<Incoming, 'date' | 'text'>, item: Stored) =>
  daysBetween(item.date, row.date) > matchDays || saysOther(row, item);

const hasPrint = (row: Incoming, { fingerprints }: Pick<Stored, 'fingerprints'>) =>
  fingerprints.some((fingerprint) => keyOf(fingerprint) === row.key);

/**
 * Whether the bank used the id of a deleted transaction again, for something else. That goes by what
 * the bank sent then and not by what the owner made of it. The content key says so exactly, and
 * nothing else keeps it. So a row that differs a little, as a day or the text can, is only taken for
 * the same one while the transaction still is as the bank sent it. Whoever adds any other row gets it
 * as a new one, never a transaction that they did not mean.
 */
function isOtherPurchase(row: Incoming, existing: Stored) {
  if (hasPrint(row, existing)) return false;
  const { text, fingerprints } = existing;
  const now = contentKey({ ...existing, description: text });
  if (fingerprints.length === 0) return now !== row.key;
  const isAsSent = fingerprints.some((fingerprint) => keyOf(fingerprint) === now);
  return !isAsSent || existing.amount !== row.amount || isElsewhere(row, existing);
}

/** Whether most words of the shorter text are in the other one. */
function sharesWords(a: Set<string>, b: Set<string>) {
  const smaller = Math.min(a.size, b.size);
  return smaller > 0 && [...a].filter((word) => b.has(word)).length / smaller >= 0.6;
}

/** Compares texts by their code units, the same everywhere. */
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Says of each row what it is, in the order given. Every existing transaction is claimed by one row
 * at most, unless the bank's ids say that several rows are the same one. Which one does not depend on
 * the order: rows take turns by day, amount, text and id, so only equal rows can trade places. The
 * steps, each for the rows the ones before left over:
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
  /**
   * Rows with an id that was used again, whose own content is known: how to go by the id after all,
   * unless another row was that transaction by then.
   */
  const reused = new Map<Incoming, () => void>();
  /** A removed row can be known by its id and by its content, and still is one row. */
  const used = new Set<Tombstone>();
  const sorted = rows.toSorted(
    (a, b) =>
      order(a.date, b.date) ||
      a.amount - b.amount ||
      order(a.text ?? '', b.text ?? '') ||
      order(a.externalId ?? '', b.externalId ?? '') ||
      Number(a.pending) - Number(b.pending) ||
      a.line - b.line,
  );
  const stored = known.stored.toSorted((a, b) => order(a.date, b.date) || order(a.id, b.id));
  const tombstones = known.tombstones.toSorted(
    (a, b) => order(a.fingerprints[0] ?? '', b.fingerprints[0] ?? '') || order(a.id, b.id),
  );

  /** The owner moved it since, and an amount of the row's currency says nothing about it there. */
  const isInOtherCurrency = ({ accountId }: Incoming, { currency }: Stored) => {
    const own = known.currencies?.get(accountId);
    return own !== undefined && currency !== undefined && currency !== own;
  };

  const settle = (row: Incoming, existing: Stored) => {
    claimed.add(existing);
    const inOtherCurrency = isInOtherCurrency(row, existing);
    const notes: RowNote[] = distrusted.has(row) ? ['id_repeated'] : [];
    const isPosting = existing.pending && !row.pending;
    let proposal: Verdict['proposal'] = 'duplicate';
    if (existing.deleted) proposal = 'deleted';
    else if (isPosting || existing.byHand || !isKnown(row, existing)) proposal = 'match';
    if (proposal === 'match' && inOtherCurrency) notes.unshift('other_currency');
    else if (proposal === 'match' && existing.amount !== row.amount) {
      const reason = existing.hasParts
        ? 'split'
        : existing.isLinked
          ? 'transfer'
          : 'amount_changed';
      notes.unshift(reason);
    }
    const isOther = existing.deleted && isOtherPurchase(row, existing);
    if (isOther || (proposal === 'duplicate' && isReused(row, existing))) {
      const isCorrected = !isOther && inOtherCurrency && existing.amount !== row.amount;
      notes.push(isCorrected ? 'other_currency' : 'id_reused');
    }
    verdicts.set(row, {
      ...{ proposal, existing, notes },
      ...(isOther && { isOther }),
      ...(inOtherCurrency && { inOtherCurrency }),
    });
  };
  /**
   * Whether only the id says that they are the same, while the day, the text or the amount says
   * otherwise. What is not posted yet can still change its amount.
   */
  const isReused = (row: Incoming, existing: Stored) =>
    !hasPrint(row, existing) &&
    (isElsewhere(row, existing) || (row.amount !== existing.amount && !row.pending));
  /** Whether the owner added the row beside one that is in another currency, whose id and content it has. */
  const isAddedBeside = (row: Incoming, existing: Stored) =>
    isInOtherCurrency(row, existing) &&
    stored.some(
      (item) =>
        item.externalIds.length === 0 && !isInOtherCurrency(row, item) && hasPrint(row, item),
    );
  const isNotThis = (row: Incoming, existing: Stored) =>
    isAddedBeside(row, existing) ||
    (existing.deleted ? isOtherPurchase(row, existing) : isReused(row, existing));
  const isKnown = (row: Incoming, existing: Stored) =>
    (!known.idsUnstable &&
      row.externalId !== null &&
      existing.externalIds.includes(`${row.accountId}|${row.externalId}`)) ||
    hasPrint(row, existing) ||
    (row.pending && existing.pending);
  const bury = (row: Incoming, tombstone: Tombstone) => {
    used.add(tombstone);
    const notes: RowNote[] = distrusted.has(row) ? ['id_repeated'] : [];
    // Of a removed row, only the content says whether it is the same.
    if (!hasPrint(row, tombstone)) notes.push('id_reused');
    verdicts.set(row, { proposal: 'deleted', existing: null, notes, tombstone });
  };
  const open = () => sorted.filter((row) => !verdicts.has(row));
  /**
   * Whether the row is a purchase that was deleted for good, beside an equal one that has its id. Of one
   * row alone nothing tells which of the two it is, so one that was added again has the ids of both. A
   * file with both of them says that they are two, and only one is here.
   */
  const isOtherOfTwo = (row: Incoming, existing: Stored) => {
    const isPosted = (one: Incoming) => !one.pending && hasPrint(one, existing);
    if (!existing.formerIds?.length || !isPosted(row)) return false;
    const [first] = [...verdicts].find(([, verdict]) => verdict.existing === existing) ?? [];
    const isAlone = !stored.some((item) => item !== existing && hasPrint(row, item));
    return !!first && isPosted(first) && first.key === row.key && isAlone;
  };

  if (!known.idsUnstable) {
    const byId = new Map(stored.flatMap((item) => item.externalIds.map((id) => [id, item])));
    const buried = Map.groupBy(
      tombstones.flatMap((item) => item.externalIds.map((id) => ({ id, item }))),
      ({ id }) => id,
    );
    const withId = sorted.filter((row) => row.externalId !== null);
    const contents = new Set(stored.flatMap(({ fingerprints }) => fingerprints.map(keyOf)));
    // One that was moved to another currency is no reason to doubt the id.
    const isHere = (row: Incoming) =>
      contents.has(row.key) &&
      stored.some((item) => hasPrint(row, item) && !isInOtherCurrency(row, item));
    const groups = Map.groupBy(withId, (row) => `${row.accountId}|${row.externalId}`);
    for (const [id, same] of groups) {
      const [row] = same;
      const existing = byId.get(id);
      const isTurned = (row: Incoming, item: Stored) =>
        item.amount === -row.amount && !!known.eitherSign?.includes(row.accountId);
      // Two amounts in different currencies say nothing about each other.
      const isOther = (row: Incoming, item: Stored) =>
        item.amount !== row.amount &&
        !isTurned(row, item) &&
        isElsewhere(row, item) &&
        (item.deleted || !isInOtherCurrency(row, item));
      if (!row) continue;
      // Several removed rows can have had the id. The one with the same content is this one.
      const gone = (buried.get(id) ?? []).map(({ item }) => item);
      const tombstone =
        gone.find(({ fingerprints }) => fingerprints.some((print) => keyOf(print) === row.key)) ??
        gone[0];
      if (same.length > 1 || (existing && isOther(row, existing)))
        for (const each of same) distrusted.add(each);
      // The other purchase was added since, and the next step finds it by its content.
      else if (existing && isNotThis(row, existing) && isHere(row))
        reused.set(row, () => claimed.has(existing) || settle(row, existing));
      else if (existing && !claimed.has(existing)) settle(row, existing);
      else if (existing && isOtherOfTwo(row, existing))
        verdicts.set(row, { proposal: 'deleted', existing: null, notes: [] });
      // A file can have a row both as pending and as posted. The bank's ids say that it is one.
      else if (existing) verdicts.set(row, { proposal: 'duplicate', existing, notes: [] });
      else if (tombstone && !hasPrint(row, tombstone) && contents.has(row.key))
        reused.set(row, () => used.has(tombstone) || bury(row, tombstone));
      else if (tombstone) bury(row, tombstone);
    }
  }

  const prints = [
    ...stored.flatMap((item) =>
      item.fingerprints.map((print) => ({ print, item, tombstone: null })),
    ),
    ...tombstones.flatMap((tombstone) =>
      tombstone.fingerprints.map((print) => ({ print, item: null, tombstone })),
    ),
  ].sort((a, b) => occurrenceOf(a.print) - occurrenceOf(b.print));
  const byKey = Map.groupBy(prints, ({ print }) => keyOf(print));
  // One that is still in an account of the row's currency comes first. A key is of one account only.
  for (const [key, [row]] of Map.groupBy(open(), ({ key }) => key)) {
    const isLast = ({ item }: (typeof prints)[number]) =>
      Number(!!row && !!item && isInOtherCurrency(row, item));
    byKey.get(key)?.sort((a, b) => isLast(a) - isLast(b));
  }
  for (const row of open()) {
    const same = byKey.get(row.key) ?? [];
    // Two prints of one transaction count once.
    const isGone = ({ item, tombstone }: (typeof same)[number]) =>
      item ? claimed.has(item) : tombstone && used.has(tombstone);
    while (same[0] && isGone(same[0])) same.shift();
    const first = same.shift();
    if (first?.item) settle(row, first.item);
    else if (first?.tombstone) bury(row, first.tombstone);
  }
  // Another row was that purchase, so the owner is asked about this one as before.
  for (const [row, goById] of reused) if (!verdicts.has(row)) goById();

  const rest = { ...known, stored, periods: coverage(rows, known) };
  matchNearby(open(), rest, claimed, settle);
  matchChanged(open(), rest, claimed, settle);
  return rows.map(
    (row) =>
      verdicts.get(row) ?? {
        proposal: 'new',
        existing: null,
        notes: distrusted.has(row) ? ['id_repeated'] : [],
      },
  );
}

/**
 * The same for the app's own export. Its ids name one transaction for ever, so a row with the id of
 * one that is here is that one, whatever was changed since and whichever account it is in now. A row
 * says so when it differs, and then brings back nothing that was deleted: whoever adds it gets what
 * the row says. All other rows go the usual way, but never for a transaction that came with another
 * id of this kind: two that are alike are two. A former id is no such one, as the row can have come from any
 * file.
 */
export function compareOwn(rows: Incoming[], known: Known): Verdict[] {
  const plain = (id: string) => id.slice(id.indexOf('|') + 1);
  const byId = <T extends Stored | Tombstone>(items: T[]) =>
    Map.groupBy(
      items.flatMap((item) =>
        [item.id, ...item.externalIds.map(plain), ...(item.formerIds ?? [])].map((id) => ({
          id,
          item,
        })),
      ),
      ({ id }) => id,
    );
  const isSame = (row: Incoming, item: Stored) =>
    item.accountId === row.accountId &&
    item.date === row.date &&
    // Of a part, only the split has the amount.
    (row.isPartial || item.amount === row.amount);
  const [stored, tombstones] = [byId(known.stored), byId(known.tombstones)];
  const verdicts = new Map<Incoming, Verdict>();
  const settled = new Set<Stored | Tombstone>();
  for (const row of rows) {
    if (row.externalId === null) continue;
    // One that was added for a row that differed has the id too.
    const found = (stored.get(row.externalId) ?? []).map(({ item }) => item);
    const existing =
      found.find((item) => isSame(row, item)) ?? found.find((item) => !item.deleted) ?? found[0];
    const gone = (tombstones.get(row.externalId) ?? []).map(({ item }) => item);
    const tombstone = gone.find((item) => hasPrint(row, item)) ?? gone[0];
    if (existing) {
      settled.add(existing);
      const isOther = !isSame(row, existing);
      const notes: RowNote[] = isOther ? ['differs'] : [];
      verdicts.set(
        row,
        existing.deleted
          ? { proposal: 'deleted', existing, notes, ...(isOther && { isOther }) }
          : { proposal: 'duplicate', existing, notes },
      );
    } else if (tombstone) {
      settled.add(tombstone);
      // Of one that no bank had, only the id is left, and it says nothing about the rest.
      const isOther = tombstone.fingerprints.length > 0 && !hasPrint(row, tombstone);
      const notes: RowNote[] = isOther ? ['id_reused'] : [];
      verdicts.set(row, { proposal: 'deleted', existing: null, notes, tombstone });
    }
  }
  const periods = coverage(rows, known);
  for (const hasId of [true, false]) {
    const open = rows.filter((row) => !verdicts.has(row) && (row.externalId !== null) === hasId);
    const canBe = (item: Stored | Tombstone) =>
      !settled.has(item) && !(hasId && item.externalIds.length > 0);
    const others = compareRows(open, {
      ...{ ...known, periods },
      stored: known.stored.filter(canBe),
      tombstones: known.tombstones.filter(canBe),
    });
    for (const [index, row] of open.entries()) {
      const verdict = others[index] as Verdict;
      verdicts.set(row, verdict);
      for (const item of [verdict.existing, verdict.tombstone]) if (item) settled.add(item);
    }
  }
  return rows.map((row) => {
    const verdict = verdicts.get(row) as Verdict;
    // One that is here stays as it is, and one that was deleted comes back whole.
    const isTaken = verdict.existing && verdict.proposal !== 'match' && !verdict.isOther;
    return row.isPartial && !isTaken
      ? { ...verdict, notes: [...verdict.notes, 'split_part'] }
      : verdict;
  });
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

/** Transactions that are alike in all that a match depends on. */
interface Alike {
  words: Words;
  /** The next one to claim is the last. */
  items: Stored[];
}
/**
 * So many different texts of one day are compared word by word, besides those with the same words.
 * No bank comes near it.
 */
const maxTexts = 40;

interface Words {
  all: Set<string>;
  /** The same for texts with the same words. */
  key: string;
}
const readWords = (...texts: (string | null)[]): Words => {
  const all = wordsOf(...texts);
  return { all, key: [...all].sort().join(' ') };
};

/** Finds candidates without comparing every row with every transaction. */
interface Place {
  groups: Alike[];
  byWords: Map<string, Alike[]>;
}
function groupAlike(items: Stored[], placeOf: (item: Stored) => string): Map<string, Place> {
  const kind = (item: Stored) =>
    JSON.stringify([
      ...[item.byHand, item.pending, item.externalIds.length > 0],
      readWords(item.payeeName, item.text).key,
    ]);
  return new Map(
    [...Map.groupBy(items, placeOf)].map(([place, items]) => {
      const kinds = [...Map.groupBy(items, kind)].sort(([a], [b]) => order(a, b));
      const groups = kinds.map(([, items]): Alike => {
        const [{ payeeName, text } = { payeeName: null, text: null }] = items;
        return { words: readWords(payeeName, text), items: items.reverse() };
      });
      return [place, { groups, byWords: Map.groupBy(groups, ({ words }) => words.key) }];
    }),
  );
}

/** Takes the first one that passes out of the groups, those with the same words first. */
function claim(
  place: Place | undefined,
  words: Words,
  test: (item: Stored, alike: boolean) => boolean,
): Stored | undefined {
  if (!place) return;
  const { groups, byWords } = place;
  const same = byWords.get(words.key) ?? [];
  const found = [...same, ...groups.slice(0, maxTexts)].find((group) => {
    const item = group.items.at(-1);
    return item && test(item, sharesWords(words.all, group.words.all));
  });
  const item = found?.items.pop();
  if (found?.items.length === 0) groups.splice(groups.indexOf(found), 1);
  return item;
}

const daysAround = (date: string, days: number) =>
  days ? [addDays(date, -days), addDays(date, days)] : [date];

/** The same payee first, and then the nearest day. */
function matchNearby(rows: Incoming[], known: Known, claimed: Set<Stored>, settle: Settle) {
  const free = known.stored.filter((item) => !item.deleted && !claimed.has(item));
  const byDay = groupAlike(free, (item) => `${item.accountId}|${item.amount}|${item.date}`);

  const canBe = (row: Incoming, item: Stored, days: number, alike: boolean) => {
    if (item.byHand) return true;
    if (item.pending) return !row.pending || alike;
    const { from, to } = known.periods.get(row.accountId) ?? { from: '', to: '' };
    const hasOtherId = row.externalId !== null && !known.idsUnstable && item.externalIds.length > 0;
    return days <= otherSourceDays && !hasOtherId && item.date >= from && item.date <= to;
  };

  const amounts = new Set(free.map((item) => `${item.accountId}|${item.amount}`));
  let open = rows
    .filter((row) => amounts.has(`${row.accountId}|${row.amount}`))
    .map((row) => ({ row, words: readWords(row.text) }));
  for (const wantsAlike of [true, false]) {
    for (let days = 0; days <= matchDays; days++) {
      open = open.filter(({ row, words }) => {
        for (const date of daysAround(row.date, days)) {
          const item = claim(
            byDay.get(`${row.accountId}|${row.amount}|${date}`),
            words,
            (item, alike) => (alike || !wantsAlike) && canBe(row, item, days, alike),
          );
          if (!item) continue;
          settle(row, item);
          return false;
        }
        return true;
      });
    }
  }
}

/** A tip or a deposit changes the amount between the day a card is used and the day it posts. */
function matchChanged(rows: Incoming[], known: Known, claimed: Set<Stored>, settle: Settle) {
  const placeOf = (item: { accountId: string; amount: number }, date: string) =>
    `${item.accountId}|${Math.sign(item.amount)}|${date}`;
  const waiting = groupAlike(
    known.stored.filter((item) => item.pending && !item.deleted && !claimed.has(item)),
    (item) => placeOf(item, item.date),
  );
  if (waiting.size === 0) return;
  let open = rows.filter((row) => !row.pending).map((row) => ({ row, words: readWords(row.text) }));
  for (let days = 0; days <= matchDays; days++) {
    open = open.filter(({ row, words }) => {
      for (const date of daysAround(row.date, days)) {
        const item = claim(waiting.get(placeOf(row, date)), words, (_, alike) => alike);
        if (!item) continue;
        settle(row, item);
        return false;
      }
      return true;
    });
  }
}
