import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { savedFilters } from '../../../db/schema/index.ts';
import { foldName } from '../../../shared/names.ts';
import type {
  SavedFilter,
  SavedFilterCreate,
  SavedFilterUpdate,
} from '../../../shared/saved-filters.ts';
import { registerFilterSchema } from '../../../shared/transactions.ts';
import { fail } from '../../lib/errors.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

/** Pinned ones first, then by name. One that can no longer be read is there without its filter. */
export const listSavedFilters = (db: Db): SavedFilter[] =>
  db
    .select()
    .from(savedFilters)
    .all()
    .map(({ id, name, pinned, filter }) => ({
      id,
      name,
      pinned,
      filter: registerFilterSchema.safeParse(filter).data ?? null,
    }))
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
  return db.insert(savedFilters).values(values).returning({ id: savedFilters.id }).get();
}

export function updateSavedFilter(db: Db, id: string, changes: SavedFilterUpdate) {
  if (changes.name !== undefined) refuseTakenName(db, changes.name, id);
  // Setting nothing at all is an error to the database.
  const updatedAt = new Date().toISOString();
  const { changes: found } = db
    .update(savedFilters)
    .set({ ...changes, updatedAt })
    .where(eq(savedFilters.id, id))
    .run();
  if (found === 0) fail(404, 'No such saved filter');
}

export function deleteSavedFilter(db: Db, id: string) {
  const { changes } = db.delete(savedFilters).where(eq(savedFilters.id, id)).run();
  if (changes === 0) fail(404, 'No such saved filter');
}
