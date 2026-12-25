import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { settings } from '../../db/schema/index.ts';
import { today } from '../../shared/dates.ts';
import type { ExclusionField, ManualField } from '../../shared/lists.ts';

/** A row on its way in from a file or a bank. `import.normalise` listeners change it in place. */
export interface DraftTransaction {
  accountId: string;
  date: string;
  amount: number;
  /** The bank's text. Listeners read it and never change it. */
  originalDescription: string | null;
  /** Saved as a payee when the import is committed. */
  payeeName: string | null;
  status: 'pending' | 'cleared';
  categoryId?: string | null;
  categorySource?: 'rule' | 'import' | null;
  tagIds: string[];
  notes?: string | null;
  reviewed?: boolean;
  excludeFromPlan?: boolean;
  excludeFromReports?: boolean;
  /** The bank's id for the row. The batch it came in says which source it belongs to. */
  externalId?: string | null;
  checkNumber?: string | null;
  /** The rules that decided something about the row. Pass them on in `transactions.changed`. */
  ruleIds?: string[];
  /** The exclusions that a rule names itself, apart from what a category brings. */
  ruleExclusions?: Partial<Record<ExclusionField, boolean>>;
  /** What the owner chose in the preview. Rules leave it alone, and it is saved as set by hand. */
  manualFields?: ManualField[];
}

export interface HookEvents {
  /** Parsed rows, before they are compared with existing ones and saved. */
  'import.normalise': {
    db: Db;
    drafts: DraftTransaction[];
    /** Give an empty list to hear which rules took too long. They changed none of the drafts. */
    slowRuleIds?: string[];
  };
  /** After transactions were added, changed or deleted. `transactionIds` are never split parts. */
  'transactions.changed': {
    db: Db;
    transactionIds: string[];
    /** What made the change, so that a listener can tell its own work from the owner's. */
    source: 'manual' | 'import' | 'sync' | 'rule' | 'recurring';
    /**
     * Those of them that the owner has just entered. Rules for entries by hand run on these now, and
     * never on an edit.
     */
    newIds?: string[];
    /**
     * The rules to count, one after another with repeats: `ruleIds` of each draft that became a new
     * row, and what `fillFromDraft` returned for each that matched one.
     */
    ruleIds?: string[];
  };
  /** Once a day. `date` is today. */
  daily: { db: Db; date: string };
}

/** The order listeners run in, whatever order the features are loaded in. */
const phases = ['fetch', 'normalise', 'rules', 'match', 'notify'] as const;

type HookEvent = keyof HookEvents;
type Listener<E extends HookEvent> = (payload: HookEvents[E]) => void | Promise<void>;
interface ListenerOptions {
  /** Unique for the event. Daily work is tracked by it, so keep it once released. */
  name: string;
  phase: (typeof phases)[number];
}
interface Registration<E extends HookEvent> extends ListenerOptions {
  listener: Listener<E>;
}

const registrations: { [E in HookEvent]: Registration<E>[] } = {
  'import.normalise': [],
  'transactions.changed': [],
  daily: [],
};

/** Runs `listener` at every `event`, in the order of the phases. Returns a way to stop. */
export function registerListener<E extends HookEvent>(
  event: E,
  listener: Listener<E>,
  { name, phase }: ListenerOptions,
) {
  const list: Registration<E>[] = registrations[event];
  if (list.some((other) => other.name === name)) {
    throw new Error(`${event} already has a listener named "${name}"`);
  }
  const registration = { name, phase, listener };
  list.push(registration);
  list.sort((a, b) => phases.indexOf(a.phase) - phases.indexOf(b.phase));
  return () => {
    const index = list.indexOf(registration);
    if (index >= 0) list.splice(index, 1);
  };
}

const logFailure = (event: string, name: string, error: unknown) =>
  console.error(`The ${event} listener "${name}" failed:`, error);

/** Refuses a field that the event does not have, also one from a spread, which would do nothing. */
type OnlyKnown<P, Known> = { [K in Exclude<keyof P, keyof Known>]: never };

/**
 * Runs the listeners one after another. Emit outside a database transaction, once the change is
 * saved: a listener that fails is then logged and does not undo it. Only `import.normalise`, which
 * runs before anything is saved, passes the failure on.
 */
export async function emit<E extends Exclude<HookEvent, 'daily'>, P extends object>(
  event: E,
  payload: HookEvents[E] & P & OnlyKnown<P, HookEvents[E]>,
) {
  for (const { name, listener } of [...registrations[event]]) {
    try {
      await listener(payload);
    } catch (error) {
      if (event === 'import.normalise') throw error;
      logFailure(event, name, error);
    }
  }
}

/** `transactions.changed` for what the owner did, unless it changed none. */
export async function emitChanged(db: Db, transactionIds: string[]) {
  if (transactionIds.length === 0) return;
  await emit('transactions.changed', { db, transactionIds, source: 'manual' });
}

const dailyKey = 'server.daily';
const minute = 60 * 1000;
const hour = 60 * minute;
const dailyLimit = 10 * minute;

/** Whose work has to be in the settings before that of today is done. */
export const dailyNames = () => registrations.daily.map(({ name }) => name);

/** Settles like the listener, or fails once the limit is up. The listener itself is not stopped. */
async function withinLimit(work: void | Promise<void>) {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Not finished after ${dailyLimit / minute} minutes`)),
      dailyLimit,
    );
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the daily listeners that have not succeeded yet today, and notes each one that does. */
async function runDaily(db: Db) {
  const date = today();
  const saved = db.select().from(settings).where(eq(settings.key, dailyKey)).get()?.value;
  const state = saved as { date: string; done: string[] } | undefined;
  const done = state?.date === date ? state.done : [];
  for (const { name, listener } of [...registrations.daily]) {
    if (done.includes(name)) continue;
    try {
      await withinLimit(listener({ db, date }));
      done.push(name);
      const value = { date, done };
      db.insert(settings)
        .values({ key: dailyKey, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    } catch (error) {
      logFailure('daily', name, error);
    }
  }
}

/**
 * Runs the daily work now and checks again every hour. A listener that failed, took more than ten
 * minutes or was cut short by a restart runs again at the next check, so it must cope with being
 * repeated, even while a slow earlier run is still going. `withDb` lends the database for each check,
 * because a restore may have put another one in its place since the last.
 * Returns a way to stop.
 */
export function startDailyTimer(withDb: (work: (db: Db) => Promise<void>) => Promise<void>) {
  let isRunning = false;
  const check = async () => {
    if (isRunning) return;
    isRunning = true;
    try {
      await withDb(runDaily);
    } catch (error) {
      console.error('The daily work could not run:', error);
    } finally {
      isRunning = false;
    }
  };
  void check();
  const timer = setInterval(check, hour);
  return () => clearInterval(timer);
}
