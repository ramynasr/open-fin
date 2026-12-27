import { matchText, nameKey } from '@/shared/names';
import type { PayeeRef } from '@/shared/reference';

interface Names {
  /** The text to search in of each payee, in the order of the list. */
  texts: string[];
  byKey: Map<string, PayeeRef>;
}

/**
 * The names of each list as they are compared. There can be thousands, and a form looks at them for
 * each key that is pressed. The list is the same one until the reference data changes.
 */
const known = new WeakMap<readonly PayeeRef[], Names>();

function namesOf(payees: readonly PayeeRef[]): Names {
  const found = known.get(payees);
  if (found) return found;
  const byKey = new Map<string, PayeeRef>();
  const texts = payees.map((payee) => {
    const { name } = payee;
    const key = nameKey(name);
    if (!byKey.has(key)) byKey.set(key, payee);
    return matchText(name);
  });
  const names = { texts, byKey };
  known.set(payees, names);
  return names;
}

/** The first payees whose name has this text in it, at most `limit` of them. */
export function findPayees(payees: readonly PayeeRef[], text: string, limit: number): PayeeRef[] {
  const { texts } = namesOf(payees);
  const query = matchText(text);
  const found: PayeeRef[] = [];
  for (const [index, payee] of payees.entries()) {
    if (found.length === limit) break;
    if (texts[index]?.includes(query)) found.push(payee);
  }
  return found;
}

/** The payee that has this name, if there is one. */
export const payeeNamed = (payees: readonly PayeeRef[], name: string): PayeeRef | null =>
  namesOf(payees).byKey.get(nameKey(name)) ?? null;
