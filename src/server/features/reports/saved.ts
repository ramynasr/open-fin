import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { savedReports } from '../../../db/schema/index.ts';
import { foldName, tidyName } from '../../../shared/names.ts';
import {
  type SavedReport,
  type SavedReportConfig,
  type SavedReportCreate,
  type SavedReportUpdate,
  savedReportConfig,
} from '../../../shared/saved-reports.ts';
import { fail } from '../../lib/errors.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

/** Null when the text is no JSON, or says something this version does not know. */
function readConfig(text: string): SavedReportConfig | null {
  try {
    return savedReportConfig.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** Pinned ones first, then by name. One that can no longer be read is listed without its settings. */
export const listSavedReports = (db: Db): SavedReport[] =>
  db
    .select({
      id: savedReports.id,
      name: savedReports.name,
      pinned: savedReports.pinned,
      updatedAt: savedReports.updatedAt,
      // As text: reading it as JSON would fail the whole list for one broken row.
      config: sql<string>`${savedReports.config}`,
    })
    .from(savedReports)
    .all()
    .map((report) => ({ ...report, config: readConfig(report.config) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || compare(a.name, b.name));

/** Two saved reports with one name could not be told apart in the list. */
function refuseTakenName(db: Db, name: string, self?: string) {
  const wanted = foldName(name);
  const other = db
    .select({ id: savedReports.id, name: savedReports.name })
    .from(savedReports)
    .all()
    .find((report) => report.id !== self && foldName(report.name) === wanted);
  if (!other) return;
  fail(409, `“${other.name}” already exists`, { code: 'name_taken', details: other });
}

export function createSavedReport(db: Db, report: SavedReportCreate): { id: string } {
  refuseTakenName(db, report.name);
  return db
    .insert(savedReports)
    .values({ ...report, name: tidyName(report.name) })
    .returning({ id: savedReports.id })
    .get();
}

export function updateSavedReport(db: Db, id: string, changes: SavedReportUpdate) {
  const { name } = changes;
  if (name !== undefined) refuseTakenName(db, name, id);
  // Setting nothing at all is an error to the database.
  const updatedAt = new Date().toISOString();
  const { changes: found } = db
    .update(savedReports)
    .set({ ...changes, ...(name !== undefined && { name: tidyName(name) }), updatedAt })
    .where(eq(savedReports.id, id))
    .run();
  if (found === 0) fail(404, 'No such report');
}

export function deleteSavedReport(db: Db, id: string) {
  const { changes } = db.delete(savedReports).where(eq(savedReports.id, id)).run();
  if (changes === 0) fail(404, 'No such report');
}
