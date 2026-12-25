import { and, desc, eq, lt, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import {
  notificationMarks as marks,
  notifications,
  notificationRules as rules,
  settings,
} from '../../db/schema/index.ts';
import { toIsoDate } from '../../shared/dates.ts';
import { newId } from '../../shared/ids.ts';
import {
  type NoticeFields,
  type NoticeText,
  readSettings,
  type SettingsOf,
} from '../../shared/notifications.ts';
import { inIds } from './in-ids.ts';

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
  /** It is the look of the day. */
  isDaily: boolean;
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
  /** Finds what there is to tell, the most important first. It must not write. */
  look: (context: Look<Fields>) => Finding[];
  /** One or a few notices for all that is too much to tell one by one. */
  sumUp?: (rest: Finding[], context: Look<Fields>) => NoticeContent[];
}

/** Gives a kind the types of its own settings. */
export const defineKind = <const Fields extends NoticeFields>(kind: NoticeKind<Fields>) => kind;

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
 * Lets the kinds look and stores what is news. It never throws because of a kind: one that fails has
 * changed nothing, is logged, and looks again next time. Returns how many notices were made.
 *
 * Call it outside a database transaction, once the cause is saved. Changes to transactions and the
 * daily work come here by themselves. For any other cause, such as a sync that failed, call
 * `checkNotices(db, { only: ['sync_failure'] })`.
 */
export function checkNotices(
  db: Db,
  { transactionIds, isDaily = false, only, now = new Date() }: CheckOptions = {},
): number {
  if (isPaused(db)) return 0;
  let made = 0;
  for (const kind of noticeKinds()) {
    if (only && !only.includes(kind.id)) continue;
    try {
      made += db.transaction((tx) =>
        check(tx, kind, { transactionIds: transactionIds ?? null, isDaily }, now),
      );
    } catch (error) {
      console.error(`The notices of kind "${kind.id}" could not be checked:`, error);
    }
  }
  if (made > 0 || isDaily) clearOld(db, now);
  return made;
}

function check(
  db: Db,
  kind: NoticeKind,
  cause: Pick<Look, 'transactionIds' | 'isDaily'>,
  now: Date,
): number {
  const rule =
    db.select().from(rules).where(eq(rules.kind, kind.id)).get() ??
    db.insert(rules).values({ kind: kind.id }).returning().get();
  if (!rule.enabled) return 0;
  const createdAt = now.toISOString();
  const context: Look = {
    ...cause,
    db,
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
  const summaries = rest.length > 0 ? (kind.sumUp ?? countOnly(kind))(rest, context) : [];
  // The list has the newest first, so the most important one goes in last.
  const rows = [
    ...told.map(({ key, title, text, link }) => ({ key, title, text, link })),
    ...summaries.map((content) => ({ ...content, key: `more:${newId()}` })),
  ].reverse();
  let made = 0;
  for (const { key, title, text, link } of rows) {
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
