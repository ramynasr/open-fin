import { and, eq, ne, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';
import type { categories, payees, tags } from '../../db/schema/index.ts';
import { foldText, nameKey } from '../../shared/names.ts';
import { fail } from './errors.ts';

type NamedTable = typeof categories | typeof payees | typeof tags;
interface NameCheck {
  /** The record that gets the name, when it exists already. */
  self?: { id: string; name: string };
  /** Among which records the name has to be the only one. */
  among?: SQL;
  /** It has the name already and comes from elsewhere, so nobody typed it just now. */
  isArriving?: boolean;
}

/**
 * Refuses a name that another record has, whatever its case or accents, and says in the details
 * which one that is. The database is less strict: "Été" and "Ete" can both come out of bank files.
 * Either of such a pair may still be written differently, as long as the database allows it.
 */
export function refuseTakenName(
  db: Db,
  namedTable: NamedTable,
  name: string,
  { self, among, isArriving = false }: NameCheck = {},
) {
  // All three have these columns, but Drizzle cannot select from a union of tables.
  const table = namedTable as typeof tags;
  const wanted = foldText(name.trim());
  const isSame =
    self && foldText(self.name) === wanted
      ? eq(table.nameKey, nameKey(name))
      : sql`fold(${table.name}) = ${wanted}`;
  const other = db
    .select({ id: table.id, name: table.name })
    .from(table)
    .where(and(isSame, among, self && ne(table.id, self.id)))
    .get();
  if (!other) return;
  if (!isArriving)
    fail(409, `“${other.name}” already exists`, { code: 'name_taken', details: other });
  fail(409, `There would be two called “${other.name}” in one place. Rename or merge one first.`, {
    code: 'child_name_taken',
    details: other,
  });
}
