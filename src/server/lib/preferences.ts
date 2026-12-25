import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { settings } from '../../db/schema/index.ts';
import { type Preferences, type PreferencesUpdate, preferencesSchema } from '../../shared/data.ts';

const key = 'data.preferences';

export function readPreferences(db: Db): Preferences {
  const stored = db.select().from(settings).where(eq(settings.key, key)).get()?.value;
  return preferencesSchema.parse(stored && typeof stored === 'object' ? stored : {});
}

export function changePreferences(db: Db, changes: PreferencesUpdate): Preferences {
  const value = { ...readPreferences(db), ...changes };
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
  return value;
}
