import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { payees } from '../../db/schema/index.ts';
import { named, nameKey } from '../../shared/names.ts';
import { byNameKey } from './names.ts';

/** The payee with this name, whatever its case. */
export function payeeNamed(db: Db, name: string) {
  const key = nameKey(name);
  return (
    db.select().from(payees).where(eq(payees.nameKey, key)).get() ??
    byNameKey(db.select().from(payees).all()).get(key)
  );
}

/** The payee with this name, which is added when there is none yet. */
export const payeeIdFor = (db: Db, name: string): string =>
  (payeeNamed(db, name) ?? db.insert(payees).values(named(name)).returning().get()).id;
