import { createHash } from 'node:crypto';
import { and, desc, eq, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, notifications, notificationRules as rules } from '../../../db/schema/index.ts';
import {
  isPageLink,
  type KindUpdate,
  type Notice,
  type NoticeFields,
  type NoticeKindSettings,
  type NoticeList,
  type NoticeSettings,
  noticeText,
  readSettings,
  settingsSchema,
} from '../../../shared/notifications.ts';
import { fail } from '../../lib/errors.ts';
import { inIds } from '../../lib/in-ids.ts';
import {
  checkNotices,
  isPaused,
  type NoticeKind,
  noticeKind,
  noticeKinds,
  savePaused,
  startAfresh,
} from '../../lib/notices.ts';

const { id, createdAt, readAt } = notifications;

type Row = typeof notifications.$inferSelect;

function toNotice({ id, kind, title, body, link, createdAt, readAt }: Row): Notice {
  const page = link !== null && isPageLink(link) ? link : null;
  return { id, kind, title, text: readText(body), link: page, createdAt, readAt };
}

/** One that cannot be read leaves a notice without text, not a list that does not load. */
function readText(body: string | null) {
  try {
    return noticeText.safeParse(JSON.parse(body ?? '[]')).data ?? [];
  } catch {
    return [];
  }
}

const readRow = (db: Db, noticeId: string): Row =>
  db.select().from(notifications).where(eq(id, noticeId)).get() ??
  fail(404, 'This notice is no longer there');

/** Those older than a notice, in the order of the list. */
const isBefore = (row: Pick<Row, 'id' | 'createdAt'>): SQL | undefined =>
  or(lt(createdAt, row.createdAt), and(eq(createdAt, row.createdAt), lt(id, row.id)));

/** The cursor holds the place, not only the id, so that it still works once its notice is gone. */
const readCursor = (cursor: string): Pick<Row, 'id' | 'createdAt'> => {
  const [createdAt, id] = cursor.split('_');
  return createdAt && id
    ? { createdAt, id }
    : fail(400, 'This is not a place in the list of notices');
};

export function listNotices(
  db: Db,
  { cursor, limit }: { cursor?: string; limit: number },
): NoticeList {
  const rows = db
    .select()
    .from(notifications)
    .where(cursor === undefined ? undefined : isBefore(readCursor(cursor)))
    .orderBy(desc(createdAt), desc(id))
    .limit(limit + 1)
    .all();
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toNotice),
    nextCursor: rows.length > limit && last ? `${last.createdAt}_${last.id}` : null,
  };
}

export const countUnread = (db: Db): number =>
  db.select({ count: sql<number>`count(*)` }).from(notifications).where(isNull(readAt)).get()
    ?.count ?? 0;

/** One that was read already keeps the moment it was read. */
export function markNotice(db: Db, noticeId: string, isRead: boolean): Notice {
  const row = readRow(db, noticeId);
  if ((row.readAt !== null) === isRead) return toNotice(row);
  const next = isRead ? new Date().toISOString() : null;
  db.update(notifications).set({ readAt: next }).where(eq(id, noticeId)).run();
  return toNotice({ ...row, readAt: next });
}

/** Marks a notice and all before it as read. */
export function markReadUpTo(db: Db, noticeId: string) {
  const row = readRow(db, noticeId);
  db.update(notifications)
    .set({ readAt: new Date().toISOString() })
    .where(and(isNull(readAt), or(eq(id, noticeId), isBefore(row))))
    .run();
}

const ruleOf = (db: Db, kind: string) => db.select().from(rules).where(eq(rules.kind, kind)).get();

function describeKind(db: Db, { id, name, summary, fields }: NoticeKind): NoticeKindSettings {
  // Until a kind has looked for the first time, it has no row and its defaults hold.
  const rule = ruleOf(db, id);
  const settings = readSettings(fields, rule?.settings);
  const chosen = chosenAccounts(fields, settings);
  const known = new Set(readAccounts(db, chosen).map((account) => account.id));
  return {
    ...{ id, name, summary, fields, settings, isOn: rule?.enabled ?? true },
    version: versionOf(settings),
    missingAccounts: chosen.filter((accountId) => !known.has(accountId)),
  };
}

const versionOf = (settings: object) =>
  createHash('sha256').update(JSON.stringify(settings)).digest('base64url').slice(0, 16);

/** The accounts that were chosen in any of the settings. */
const chosenAccounts = (fields: NoticeFields, settings: Record<string, unknown>) => [
  ...new Set(
    Object.entries(fields).flatMap(([name, { type }]) =>
      type === 'accounts' ? ((settings[name] ?? []) as string[]) : [],
    ),
  ),
];
const readAccounts = (db: Db, ids: string[]) =>
  db
    .select({ id: accounts.id, kind: accounts.kind })
    .from(accounts)
    .where(inIds(accounts.id, ids))
    .all();

export const readNoticeSettings = (db: Db): NoticeSettings => ({
  isPaused: isPaused(db),
  kinds: noticeKinds().map((kind) => describeKind(db, kind)),
});

/** After a pause, how things are by then is where every kind starts from. */
export function setPaused(db: Db, value: boolean) {
  if (value === isPaused(db)) return;
  db.transaction((tx) => {
    savePaused(tx, value);
    if (!value) startAfresh(tx);
  });
  checkNotices(db);
}

/** Changes one kind. What a new setting finds is told at once, unless the kind was off. */
export function updateKind(db: Db, kindId: string, { isOn, settings, version }: KindUpdate) {
  const kind = noticeKind(kindId) ?? fail(404, 'There is no such kind of notice');
  const changes = settingsSchema(kind.fields).safeParse(settings ?? {});
  if (!changes.success) {
    fail(400, changes.error.issues[0]?.message ?? 'Some of the settings are not valid', {
      code: 'validation',
      details: changes.error.issues,
    });
  }
  const chosen = chosenAccounts(kind.fields, changes.data ?? {});
  if (
    readAccounts(db, chosen).filter((account) => account.kind === 'cash').length < chosen.length
  ) {
    fail(400, 'Choose only accounts that are there and hold money', { code: 'validation' });
  }
  db.transaction((tx) => {
    const rule = ruleOf(tx, kindId) ?? tx.insert(rules).values({ kind: kindId }).returning().get();
    const current = readSettings(kind.fields, rule.settings);
    if (settings && version !== versionOf(current)) {
      fail(409, 'These settings were changed somewhere else in the meantime. Look at them again.', {
        code: 'settings_outdated',
      });
    }
    tx.update(rules)
      .set({
        settings: { ...current, ...changes.data },
        enabled: isOn ?? rule.enabled,
        ...(isOn && !rule.enabled && { since: null }),
      })
      .where(eq(rules.id, rule.id))
      .run();
  });
  const followers = noticeKinds().filter(({ goesBy }) => goesBy === kindId);
  checkNotices(db, { only: [kindId, ...followers.map(({ id }) => id)] });
  return describeKind(db, kind);
}
