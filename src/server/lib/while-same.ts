import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client.ts';

/** So many answers are kept for each database. */
const most = 50;
const known = new WeakMap<Db, { state: unknown; answers: Map<string, unknown> }>();

/**
 * Works something out from the records, and gives the same answer again for the same `key` until any of
 * the records changes, whoever changes it. The key has to say all that the answer depends on besides the
 * records. For what is asked for again and again, such as a total beside each page of a list.
 *
 * Not for use inside a database transaction that writes. The count of changed rows does not go back when
 * that is rolled back, so an answer worked out in it stays, with what was never saved. Nothing does this.
 */
export function whileSame<T>(db: Db, key: string, work: () => T): T {
  // The rows that this connection changed, and a number that is another one once anyone else did.
  const { state } = db.get<{ state: string }>(
    sql`select total_changes() || '.' || data_version as state from pragma_data_version`,
  );
  let kept = known.get(db);
  if (kept?.state !== state) {
    kept = { state, answers: new Map() };
    known.set(db, kept);
  }
  const { answers } = kept;
  if (answers.has(key)) return answers.get(key) as T;
  const answer = work();
  const [oldest] = answers.keys();
  if (oldest !== undefined && answers.size >= most) answers.delete(oldest);
  answers.set(key, answer);
  return answer;
}
