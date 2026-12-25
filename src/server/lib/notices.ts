import { and, desc, eq, gte, lt, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import {
  notificationMarks as marks,
  notifications,
  notificationRules as rules,
  settings,
  transactions,
} from '../../db/schema/index.ts';
import { toIsoDate } from '../../shared/dates.ts';
import { newId } from '../../shared/ids.ts';
import type { LedgerFilter, LedgerLine } from '../../shared/ledger.ts';
import {
  isPageLink,
  type NoticeFields,
  type NoticeText,
  readSettings,
  type SettingsOf,
} from '../../shared/notifications.ts';
import { inIds } from './in-ids.ts';
import { ledgerLines } from './ledger.ts';

/** What the owner reads. */
export interface NoticeContent {
  /** Plain text without amounts, which would show when the owner hides them. */
  title: string;
  text: NoticeText;
  /** The page of the app that shows the cause, such as `/accounts/<id>`. */
  link: string | null;
}

/** Something a kind has found. */
export interface Finding extends NoticeContent {
  /** What it is about, for example the id of a transaction. */
  subject: string;
  /** For news that can come back: the month, for example. Each period starts afresh. */
  period?: string;
  /** Only for a kind that tells a `change`: whether it is so. Give the subjects where it is not, too. */
  holds?: boolean;
  /** Only for a kind that tells a `change`: tells it once for each of these, such as a day. */
  oncePer?: string;
  /** Remembered without a word, because another finding of the same look says it. */
  isQuiet?: boolean;
}

export interface Look<Fields extends NoticeFields = NoticeFields> {
  db: Db;
  today: string;
  settings: SettingsOf<Fields>;
  /** What was added before this moment is not news. */
  since: string;
  /** What has just been added, changed or deleted. Null when that is not why this look is taken. */
  transactionIds: string[] | null;
}

export interface NoticeKind<Fields extends NoticeFields = NoticeFields> {
  /** Stays the same once it is released, because what was told is stored under it. */
  id: string;
  name: string;
  /** One sentence for the settings page. */
  summary: string;
  /**
   * `each`: every subject is news once, and stays told for good.
   * `change`: it is news when something becomes so that was not so at an earlier look. A subject that
   * is seen for the first time is only remembered.
   */
  tells: 'each' | 'change';
  /** What the owner can set, with the defaults. An empty object for nothing. */
  fields: Fields;
  /** Another kind whose settings it goes by as well, see `settingsOf`. It looks again when those change. */
  goesBy?: string;
  /** Finds what there is to tell, the most important first. It must not write. */
  look: (context: Look<Fields>) => Finding[];
  /**
   * One or a few notices for all that is too much to tell one by one. `all` has those that are told as
   * well, for a link that finds both. A number that is said has to be that of what the link shows.
   */
  sumUp?: (rest: Finding[], context: Look<Fields>, all: Finding[]) => NoticeContent[];
}

/** Gives a kind the types of its own settings. */
export const defineKind = <const Fields extends NoticeFields>(kind: NoticeKind<Fields>) => kind;

/**
 * The lines of transactions that were added since the kind began to tell, dated from `from` up to
 * today. After a change, only those of what has changed. In every other look all of them, so that what
 * was missed, by a crash or by a look that failed, is found the next day.
 */
export function newLines(
  { db, today, since, transactionIds }: Pick<Look, 'db' | 'today' | 'since' | 'transactionIds'>,
  { from, ...filter }: Omit<LedgerFilter, 'transactionIds' | 'to' | 'from'> & { from: string },
): LedgerLine[] {
  const { id, date, createdAt } = transactions;
  const added = db
    .select({ id })
    .from(transactions)
    .where(
      and(
        transactionIds ? inIds(id, transactionIds) : undefined,
        gte(date, from),
        gte(createdAt, since),
      ),
    )
    .all()
    .map((row) => row.id);
  if (added.length === 0) return [];
  // A part that was made later belongs to a split that is not new.
  const isNew = new Set(added);
  return ledgerLines(db, { ...filter, from, to: today, transactionIds: added }).filter((line) =>
    isNew.has(line.transactionId),
  );
}

const kinds = new Map<string, NoticeKind>();

/** Call it once, in the `routes.ts` of the feature that knows about it. Returns a way to take it back. */
export function registerNoticeKind<Fields extends NoticeFields>(kind: NoticeKind<Fields>) {
  if (kinds.has(kind.id)) throw new Error(`There is already a kind of notice "${kind.id}"`);
  // Its settings are always read with its own fields.
  kinds.set(kind.id, kind as unknown as NoticeKind);
  return () => void kinds.delete(kind.id);
}

export const noticeKinds = (): NoticeKind[] =>
  [...kinds.values()].toSorted((a, b) => a.name.localeCompare(b.name, 'en-CA'));
export const noticeKind = (id: string): NoticeKind | undefined => kinds.get(id);

/** The settings of a kind, for another one that goes by them too. */
export function settingsOf<Fields extends NoticeFields>(
  db: Db,
  { id, fields }: Pick<NoticeKind<Fields>, 'id' | 'fields'>,
): SettingsOf<Fields> {
  const rule = db.select().from(rules).where(eq(rules.kind, id)).get();
  return readSettings(fields, rule?.settings);
}

const pausedKey = 'notifications.paused';

export const isPaused = (db: Db): boolean =>
  db.select().from(settings).where(eq(settings.key, pausedKey)).get()?.value === true;

export function savePaused(db: Db, value: boolean) {
  db.insert(settings)
    .values({ key: pausedKey, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}

/** The most notices that one look of one kind makes. The rest go into a notice of their own. */
export const mostAtOnce = 20;

interface CheckOptions {
  transactionIds?: string[];
  isDaily?: boolean;
  /** Only these kinds. */
  only?: string[];
  /** For the demo data, which looks at days that have passed. */
  now?: Date;
}

/**
 * Lets the kinds look and stores what is news. It never throws, because what caused it is saved and
 * done: a kind that fails has changed nothing, is logged, and looks again next time. Returns how many
 * notices were made.
 *
 * Call it outside a database transaction, once the cause is saved. Changes to transactions and the
 * daily work come here by themselves. For any other cause, such as a sync that failed, call
 * `checkNotices(db, { only: ['sync_failure'] })`.
 */
export function checkNotices(
  db: Db,
  { transactionIds, isDaily = false, only, now = new Date() }: CheckOptions = {},
): number {
  // Whether there is a pause is not known when it cannot be read, and then nothing is told.
  if (attempt('It could not be read whether notices are paused', () => isPaused(db)) ?? true)
    return 0;
  let made = 0;
  for (const kind of noticeKinds()) {
    if (only && !only.includes(kind.id)) continue;
    made +=
      attempt(`The notices of kind "${kind.id}" could not be checked`, () =>
        db.transaction((tx) => check(tx, kind, transactionIds ?? null, now)),
      ) ?? 0;
  }
  if (made > 0 || isDaily)
    attempt('Old notices could not be cleared away', () => clearOld(db, now));
  return made;
}

function attempt<Result>(failure: string, action: () => Result): Result | undefined {
  try {
    return action();
  } catch (error) {
    console.error(`${failure}:`, error);
    return undefined;
  }
}

function check(db: Db, kind: NoticeKind, transactionIds: string[] | null, now: Date): number {
  const rule =
    db.select().from(rules).where(eq(rules.kind, kind.id)).get() ??
    db.insert(rules).values({ kind: kind.id }).returning().get();
  if (!rule.enabled) return 0;
  const createdAt = now.toISOString();
  const context: Look = {
    ...{ db, transactionIds },
    today: toIsoDate(now),
    settings: readSettings(kind.fields, rule.settings),
    since: rule.since ?? createdAt,
  };
  const news = remember(db, kind, kind.look(context));
  if (rule.since === null) {
    // The first look only learns how things are.
    db.update(rules).set({ since: createdAt }).where(eq(rules.id, rule.id)).run();
    return 0;
  }
  const told = news.slice(0, mostAtOnce);
  const rest = news.slice(mostAtOnce);
  const summaries = rest.length > 0 ? (kind.sumUp ?? countOnly(kind))(rest, context, news) : [];
  // The list has the newest first, so the most important one goes in last.
  const rows = [
    ...told.map(({ key, title, text, link }) => ({ key, title, text, link })),
    ...summaries.map((content) => ({ ...content, key: `more:${newId()}` })),
  ].reverse();
  let made = 0;
  for (const { key, title, text, link } of rows) {
    if (link !== null && !isPageLink(link)) {
      throw new Error(`"${link}" is not a page a notice can lead to; see linkedPages`);
    }
    made += db
      .insert(notifications)
      .values({
        ...{ ruleId: rule.id, kind: kind.id, title, link, createdAt },
        body: JSON.stringify(text),
        dedupeKey: `${kind.id}:${key}`,
      })
      .onConflictDoNothing({ target: notifications.dedupeKey })
      .run().changes;
  }
  return made;
}

const countOnly =
  (kind: NoticeKind) =>
  (rest: Finding[]): NoticeContent[] => [
    { title: `${kind.name}: ${rest.length.toLocaleString('en-CA')} more`, text: [], link: null },
  ];

/** Notes what was found, and gives back what is news, each with the key it is told under. */
function remember(db: Db, kind: NoticeKind, findings: Finding[]) {
  const known = new Map<string, { holds: boolean; times: number }>();
  const subjects = new Set<string>();
  const markOf = ({ subject, period = '' }: Pick<Finding, 'subject' | 'period'>) =>
    JSON.stringify([subject, period]);
  const stored = db
    .select()
    .from(marks)
    .where(
      and(
        eq(marks.kind, kind.id),
        inIds(marks.subject, new Set(findings.map(({ subject }) => subject))),
      ),
    )
    .all();
  for (const mark of stored) {
    known.set(markOf(mark), mark);
    subjects.add(mark.subject);
  }

  const changed = new Map<string, typeof marks.$inferInsert>();
  const news = findings.flatMap((finding) => {
    const { subject, period = '', holds = true, oncePer, isQuiet = false } = finding;
    const mark = known.get(markOf(finding));
    if (mark && (kind.tells === 'each' || mark.holds === holds)) return [];
    const times = (mark?.times ?? 0) + (holds ? 1 : 0);
    const next = { holds, times };
    changed.set(markOf(finding), { kind: kind.id, subject, period, ...next });
    known.set(markOf(finding), next);
    const isNews = kind.tells === 'each' || (holds && subjects.has(subject));
    if (!isNews || isQuiet) return [];
    const once = kind.tells === 'each' ? [] : [oncePer ?? times];
    return [{ ...finding, key: [subject, period, ...once].join(':') }];
  });
  // Together, because an import can bring thousands.
  const rows = [...changed.values()];
  for (let from = 0; from < rows.length; from += marksAtOnce) {
    db.insert(marks)
      .values(rows.slice(from, from + marksAtOnce))
      .onConflictDoUpdate({
        target: [marks.kind, marks.subject, marks.period],
        set: { holds: sql`excluded.holds`, times: sql`excluded.times` },
      })
      .run();
  }
  return news;
}
const marksAtOnce = 500;

/** For what the owner has just made so, and knows: a kind that tells `each` does not tell it any more. */
export function markAsTold(
  db: Db,
  kind: Pick<NoticeKind, 'id'>,
  { subject, period = '' }: Pick<Finding, 'subject' | 'period'>,
) {
  db.insert(marks).values({ kind: kind.id, subject, period }).onConflictDoNothing().run();
}

/** Notices stay for `daysKept` days, and the newest `mostKept` also after that. */
export const mostKept = 500;
export const daysKept = 90;

function clearOld(db: Db, now: Date) {
  const { id, createdAt } = notifications;
  const newest = db
    .select({ id })
    .from(notifications)
    .orderBy(desc(createdAt), desc(id))
    .limit(mostKept);
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - daysKept);
  db.delete(notifications)
    .where(and(lt(createdAt, oldest.toISOString()), notInArray(id, newest)))
    .run();
}

/** Makes the next look of a kind, or of all, one that only learns how things are. */
export function startAfresh(db: Db, kind?: string) {
  db.update(rules)
    .set({ since: null })
    .where(kind === undefined ? undefined : eq(rules.kind, kind))
    .run();
}
