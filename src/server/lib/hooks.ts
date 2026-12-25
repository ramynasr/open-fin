import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { settings } from '../../db/schema/index.ts';
import { today } from '../../shared/dates.ts';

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
  externalId?: string | null;
  checkNumber?: string | null;
}

export interface HookEvents {
  /** Parsed rows, before they are compared with existing ones and saved. */
  'import.normalise': { db: Db; drafts: DraftTransaction[] };
  /** After transactions were added, changed or deleted. `transactionIds` are never split parts. */
  'transactions.changed': {
    db: Db;
    transactionIds: string[];
    /** What made the change, so that a listener can tell its own work from the owner's. */
    source: 'manual' | 'import' | 'sync' | 'rule' | 'recurring';
  };
  /** Once a day, or when the server next starts. `date` is today. */
  daily: { db: Db; date: string };
}

type HookEvent = keyof HookEvents;
type Listener<E extends HookEvent> = (payload: HookEvents[E]) => void | Promise<void>;

const listeners: { [E in HookEvent]: Set<Listener<E>> } = {
  'import.normalise': new Set(),
  'transactions.changed': new Set(),
  daily: new Set(),
};

/** Runs `listener` at every `event`, after those registered before it. Returns a way to stop. */
export function registerListener<E extends HookEvent>(event: E, listener: Listener<E>) {
  listeners[event].add(listener);
  return () => {
    listeners[event].delete(listener);
  };
}

/**
 * Runs the listeners one after another. Emit outside a database transaction, once the change is
 * saved: a listener that fails is then logged and does not undo it. Only `import.normalise`, which
 * runs before anything is saved, passes the failure on.
 */
export async function emit<E extends HookEvent>(event: E, payload: HookEvents[E]) {
  for (const listener of listeners[event]) {
    try {
      await listener(payload);
    } catch (error) {
      if (event === 'import.normalise') throw error;
      console.error(`A listener for ${event} failed:`, error);
    }
  }
}

const lastDailyRun = 'server.lastDailyRun';
const hour = 60 * 60 * 1000;

/** Emits `daily` now if it has not run today, then checks every hour. Returns a way to stop. */
export function startDailyTimer(db: Db) {
  const check = () => {
    const date = today();
    const last = db.select().from(settings).where(eq(settings.key, lastDailyRun)).get();
    if (last?.value === date) return;
    db.insert(settings)
      .values({ key: lastDailyRun, value: date })
      .onConflictDoUpdate({ target: settings.key, set: { value: date } })
      .run();
    void emit('daily', { db, date });
  };
  check();
  const timer = setInterval(check, hour);
  return () => clearInterval(timer);
}
