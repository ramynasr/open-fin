import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { savedFilters } from '../../../db/schema/index.ts';
import { foldName, tidyName } from '../../../shared/names.ts';
import type {
  SavedFilter,
  SavedFilterCreate,
  SavedFilterUpdate,
} from '../../../shared/saved-filters.ts';
import { type RegisterFilter, registerFilterSchema } from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

/** Null when the text is no JSON, or says something this version does not know. */
function readFilter(text: string): RegisterFilter | null {
  try {
    return registerFilterSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** Pinned ones first, then by name. One that can no longer be read is there without its filter. */
export const listSavedFilters = (db: Db): SavedFilter[] =>
  db
    .select({
      id: savedFilters.id,
      name: savedFilters.name,
      pinned: savedFilters.pinned,
      // As text: reading it as JSON would fail the whole list for one broken row.
      filter: sql<string>`${savedFilters.filter}`,
    })
    .from(savedFilters)
    .all()
    .map((saved) => ({ ...saved, filter: readFilter(saved.filter) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || compare(a.name, b.name));

/** Two with one name could not be told apart in the list. */
function refuseTakenName(db: Db, name: string, self?: string) {
  const wanted = foldName(name);
  const other = db
    .select({ id: savedFilters.id, name: savedFilters.name })
    .from(savedFilters)
    .all()
    .find((saved) => saved.id !== self && foldName(saved.name) === wanted);
  if (!other) return;
  fail(409, `“${other.name}” already exists`, { code: 'name_taken', details: other });
}

export function createSavedFilter(db: Db, values: SavedFilterCreate): { id: string } {
  refuseTakenName(db, values.name);
  return db
    .insert(savedFilters)
    .values({ ...values, name: tidyName(values.name) })
    .returning({ id: savedFilters.id })
    .get();
}

export function updateSavedFilter(db: Db, id: string, changes: SavedFilterUpdate) {
  const { name } = changes;
  if (name !== undefined) refuseTakenName(db, name, id);
  // Setting nothing at all is an error to the database.
  const updatedAt = new Date().toISOString();
  const { changes: found } = db
    .update(savedFilters)
    .set({ ...changes, ...(name !== undefined && { name: tidyName(name) }), updatedAt })
    .where(eq(savedFilters.id, id))
    .run();
  if (found === 0) fail(404, 'No such saved filter');
}

export function deleteSavedFilter(db: Db, id: string) {
  const { changes } = db.delete(savedFilters).where(eq(savedFilters.id, id)).run();
  if (changes === 0) fail(404, 'No such saved filter');
}
