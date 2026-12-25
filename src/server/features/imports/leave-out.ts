import type { Database } from 'better-sqlite3';

/**
 * Takes the files of waiting imports out of a copy of the database. Their text has whole numbers of
 * accounts and cards, which nothing else in the records has, so it must not go along in a backup or
 * an export. What is left of the import says that the file has to be uploaded again. The copy is
 * written anew, because SQLite leaves old text behind in it: also that of imports saved long ago.
 */
export function leaveOutWaiting(copy: Database) {
  copy.exec(`
    update import_batches set status = 'failed', preview = null
      where status = 'preview' and source <> 'sync';
    vacuum;
  `);
}
