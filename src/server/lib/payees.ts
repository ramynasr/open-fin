import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import { payees } from '../../db/schema/index.ts';
import { named } from '../../shared/names.ts';

/** The payee with this name, whatever its case, which is added when there is none yet. */
export function payeeIdFor(db: Db, name: string): string {
  const values = named(name);
  const known = db.select().from(payees).where(eq(payees.nameKey, values.nameKey)).get();
  return (known ?? db.insert(payees).values(values).returning().get()).id;
}
