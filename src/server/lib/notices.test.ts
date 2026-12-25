import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database } from '../../db/client.ts';
import {
  notificationMarks as marks,
  notifications,
  notificationRules as rules,
} from '../../db/schema/index.ts';
import type { NoticeFields } from '../../shared/notifications.ts';
import {
  checkNotices,
  daysKept,
  type Finding,
  isPaused,
  type Look,
  mostAtOnce,
  mostKept,
  type NoticeKind,
  registerNoticeKind,
  savePaused,
  startAfresh,
} from './notices.ts';
import { createTestDb } from './testing.ts';

let db: Database;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  db = createTestDb();
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

const about = (subject: string, more: Partial<Finding> = {}): Finding => ({
  ...{ subject, title: `About ${subject}`, text: [], link: null },
  ...more,
});
/** Registers a kind for this test only, which finds what `finds` holds at the time. */
function kindOf(finds: { now: Finding[] }, more: Partial<NoticeKind> = {}) {
  const kind: NoticeKind = {
    ...{ id: 'test', name: 'Test', summary: '', tells: 'each', fields: {} },
    look: () => finds.now,
    ...more,
  };
  cleanups.push(registerNoticeKind(kind));
  /** What a look tells, oldest first. */
  return (at?: Date) => {
    const before = new Set(titles());
    checkNotices(db, { only: [kind.id], now: at });
    return titles().filter((title) => !before.has(title));
  };
}
const titles = () =>
  db
    .select()
    .from(notifications)
    .orderBy(notifications.createdAt, notifications.id)
    .all()
    .map(({ title, dedupeKey }) => `${title} (${dedupeKey})`);

describe('a kind that tells each', () => {
  it('only learns what is there at the first look, and tells what is new once', () => {
    const finds = { now: [about('a')] };
    const look = kindOf(finds);
    expect(look()).toEqual([]);
    finds.now = [about('a'), about('b')];
    expect(look()).toEqual(['About b (test:b:)']);
    expect(look()).toEqual([]);
    finds.now = [];
    look();
    finds.now = [about('b', { title: 'Another text' }), about('b')];
    expect(look()).toEqual([]);
  });

  it('tells it again in another period', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds);
    look();
    finds.now = [about('a', { period: '2026-11' })];
    expect(look()).toEqual(['About a (test:a:2026-11)']);
    finds.now = [about('a', { period: '2026-11' }), about('a', { period: '2026-12' })];
    expect(look()).toEqual(['About a (test:a:2026-12)']);
  });

  it('does not tell it again once the notice has been cleared away', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds);
    look();
    finds.now = [about('a')];
    look();
    db.delete(notifications).run();
    expect(look()).toEqual([]);
  });

  it('tells a subject that is found twice in one look once', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds);
    look();
    finds.now = [about('a'), about('a')];
    expect(look()).toHaveLength(1);
  });
});

describe('a kind that tells a change', () => {
  it('tells it when it becomes so, and again only after it was not', () => {
    const finds = { now: [about('a', { holds: false })] };
    const look = kindOf(finds, { tells: 'change' });
    const told: number[] = [];
    for (const holds of [false, false, true, true, false, true, true]) {
      finds.now = [about('a', { holds })];
      told.push(look().length);
    }
    expect(told).toEqual([0, 0, 1, 0, 0, 1, 0]);
  });

  it('only remembers what it sees for the first time', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds, { tells: 'change' });
    look();
    finds.now = [about('new', { holds: true })];
    expect(look()).toEqual([]);
    finds.now = [about('new', { holds: false })];
    look();
    finds.now = [about('new', { holds: true })];
    expect(look()).toHaveLength(1);
  });

  it('starts each period afresh, also when it is so from the first day', () => {
    const finds = { now: [about('a', { period: '11', holds: false })] };
    const look = kindOf(finds, { tells: 'change' });
    look();
    finds.now = [about('a', { period: '12', holds: true })];
    expect(look()).toEqual(['About a (test:a:12:1)']);
    expect(look()).toEqual([]);
  });

  it('tells it once a day at most when it says so', () => {
    const at = (day: string, holds: boolean) => about('a', { holds, oncePer: day });
    const finds = { now: [at('1', false)] };
    const look = kindOf(finds, { tells: 'change' });
    look();
    const told = [at('1', true), at('1', false), at('1', true), at('2', false), at('2', true)].map(
      (finding) => {
        finds.now = [finding];
        return look().length;
      },
    );
    expect(told).toEqual([1, 0, 0, 0, 1]);
  });
});

describe('a finding that another one speaks for', () => {
  it('is remembered without a word', () => {
    const finds = { now: [about('a', { holds: false })] };
    const look = kindOf(finds, { tells: 'change' });
    look();
    finds.now = [about('a', { holds: true, isQuiet: true })];
    expect(look()).toEqual([]);
    finds.now = [about('a', { holds: true })];
    expect(look()).toEqual([]);
  });
});

describe('many at once', () => {
  it('remembers every one of thousands', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds, { tells: 'each' });
    look();
    finds.now = Array.from({ length: 1200 }, (_, index) => about(`${index}`));
    expect(look()).toHaveLength(mostAtOnce + 1);
    expect(look()).toEqual([]);
    expect(db.select().from(marks).all()).toHaveLength(1200);
  });

  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, index) => about(String(from + index)));

  it('tells the first ones, the most important as the newest, and sums up the rest', () => {
    const finds = { now: [] as Finding[] };
    const sumUp = vi.fn((rest: Finding[]) => [
      {
        title: `And ${rest.length}`,
        text: [{ amount: 5, currency: 'CAD' as const }],
        link: '/plan',
      },
    ]);
    const look = kindOf(finds, { sumUp });
    look();
    finds.now = many(1, mostAtOnce + 143);
    const told = look();
    expect(told).toHaveLength(mostAtOnce + 1);
    expect(told[0]).toMatch(/^And 143 /);
    expect(told[1]).toMatch(new RegExp(`^About ${mostAtOnce} `));
    expect(told.at(-1)).toMatch(/^About 1 /);
    expect(db.select().from(notifications).all()[0]).toMatchObject({
      link: '/plan',
      body: '[{"amount":5,"currency":"CAD"}]',
    });
    // Those in the sum were told as well.
    expect(look()).toEqual([]);
  });

  it('sums up nothing when all of them fit', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds);
    look();
    finds.now = many(1, mostAtOnce);
    expect(look()).toHaveLength(mostAtOnce);
  });

  it('counts the rest for a kind that cannot sum up', () => {
    const finds = { now: [] as Finding[] };
    const look = kindOf(finds);
    look();
    finds.now = many(1, mostAtOnce + 1);
    expect(look()[0]).toMatch(/^Test: 1 more /);
  });
});

it('makes no notice that leads out of the app', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const finds = { now: [] as Finding[] };
  const look = kindOf(finds);
  look();
  const wrong = [
    'https://example.com/x',
    '//example.com/plan',
    '/\\example.com/plan',
    '/\t/example.com/plan',
  ];
  for (const link of [...wrong, 'plan', '/nowhere', '/']) {
    finds.now = [about('a', { link })];
    expect(look(), link).toEqual([]);
    expect(log.mock.lastCall?.[1]).toMatchObject({ message: expect.stringContaining(link) });
  }
  for (const link of ['/plan', '/accounts/1', '/transactions?open=1', '/trackers/1#top']) {
    finds.now = [about(link, { link })];
    expect(look(), link).toHaveLength(1);
  }
});

describe('pausing and switching off', () => {
  it('tells nothing during a pause, nor afterwards what happened in it', () => {
    const [each, change] = [{ now: [] as Finding[] }, { now: [about('x', { holds: false })] }];
    const looks = [kindOf(each), kindOf(change, { id: 'other', tells: 'change' })];
    const look = () => looks.flatMap((one) => one());
    look();
    savePaused(db, true);
    expect(isPaused(db)).toBe(true);
    each.now = [about('a')];
    change.now = [about('x', { holds: true })];
    expect(look()).toEqual([]);
    savePaused(db, false);
    startAfresh(db);
    expect(look()).toEqual([]);

    each.now = [about('a'), about('b')];
    change.now = [about('x', { holds: false })];
    expect(look()).toHaveLength(1);
    change.now = [about('x', { holds: true })];
    expect(look()).toHaveLength(1);
  });

  it('does not ask a kind that is off', () => {
    const look = vi.fn(() => []);
    kindOf({ now: [] }, { look });
    db.insert(rules).values({ kind: 'test', enabled: false }).run();
    checkNotices(db);
    expect(look).not.toHaveBeenCalled();
  });
});

describe('a kind that fails', () => {
  it('is logged, has changed nothing, and does not keep the others from telling', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const finds = { now: [] as Finding[] };
    let isBroken = false;
    const broken = kindOf(finds, {
      id: 'a-broken',
      name: 'A',
      look() {
        if (isBroken) throw new Error('broken');
        return finds.now;
      },
      sumUp() {
        throw new Error('broken sum');
      },
    });
    const other = kindOf(finds, { id: 'z-other', name: 'Z' });
    broken();
    other();
    isBroken = true;
    finds.now = [about('a')];
    checkNotices(db, { only: ['a-broken', 'z-other'] });
    expect(titles()).toEqual(['About a (z-other:a:)']);
    expect(log.mock.calls[0]?.[0]).toContain('a-broken');

    // It is told late, but not lost.
    isBroken = false;
    expect(broken()).toEqual(['About a (a-broken:a:)']);
    // A failure halfway leaves no marks either.
    finds.now = Array.from({ length: mostAtOnce + 1 }, (_, index) => about(`many ${index}`));
    broken();
    expect(db.select().from(marks).where(eq(marks.kind, 'a-broken')).all()).toHaveLength(1);
  });

  it('starts silently when its first look failed', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let isBroken = true;
    const look = kindOf(
      { now: [] },
      {
        look() {
          if (isBroken) throw new Error('broken');
          return [about('a')];
        },
      },
    );
    look();
    isBroken = false;
    expect(look()).toEqual([]);
  });
});

it('gives a kind its settings, with the default for what is missing or damaged', () => {
  const seen: Look[] = [];
  const amounts = { type: 'amounts', label: '', default: { CAD: 100, USD: 200 } } as const;
  const days = { type: 'number', label: '', unit: '', min: 1, max: 9, default: 3 } as const;
  const fields = { amounts, days, more: days } satisfies NoticeFields;
  const look = (context: Look) => {
    seen.push(context);
    return [];
  };
  kindOf({ now: [] }, { fields, look });
  const settings = { amounts: { CAD: -5, USD: 1 }, days: 7, gone: true };
  db.insert(rules).values({ kind: 'test', settings, since: '2026-01-01' }).run();
  checkNotices(db, { only: ['test'], transactionIds: ['t'], now: new Date('2026-12-25T12:00:00') });
  expect(seen[0]).toMatchObject({
    settings: { amounts: amounts.default, days: 7, more: 3 },
    ...{ transactionIds: ['t'], since: '2026-01-01', today: '2026-12-25' },
  });
  db.run(sql`update notification_rules set settings = '[]'`);
  checkNotices(db, { only: ['test'], isDaily: true });
  expect(seen[1]).toMatchObject({
    settings: { days: 3 },
    transactionIds: null,
  });
});

it('refuses two kinds with one id', () => {
  kindOf({ now: [] });
  expect(() => kindOf({ now: [] })).toThrow('"test"');
});

describe('clearing away', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const add = (count: number, days: number) =>
    db
      .insert(notifications)
      .values(
        Array.from({ length: count }, (_, index) => ({
          ...{ kind: 'old', title: `${days}`, createdAt: daysAgo(days) },
          dedupeKey: `${days} ${index}`,
        })),
      )
      .run();
  const left = () =>
    db.all<{ title: string; count: number }>(
      sql`select title, count(*) as count from notifications group by title order by title`,
    );

  it('keeps all of the last 90 days, however many', () => {
    add(mostKept + 50, daysKept - 1);
    add(30, daysKept + 1);
    checkNotices(db, { isDaily: true, only: [], now });
    expect(left()).toEqual([{ title: '89', count: mostKept + 50 }]);
  });

  it('keeps the newest 500, however old', () => {
    add(20, 200);
    add(mostKept - 5, 100);
    checkNotices(db, { isDaily: true, only: [], now });
    expect(left()).toEqual([
      { title: '100', count: mostKept - 5 },
      { title: '200', count: 5 },
    ]);
  });
});
