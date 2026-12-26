import type { Db } from '../../../db/client.ts';
import { categories, payeeAliases, payees } from '../../../db/schema/index.ts';
import { nameKey } from '../../../shared/names.ts';
import { longestPayeeName } from '../../../shared/payees.ts';
import { byNameKey } from '../../lib/names.ts';

/**
 * A payee suggested by the bank's text: without the mark of a payment processor in front and the
 * numbers behind, and not in capitals. The bank's text itself is kept elsewhere.
 */
export function cleanPayee(text: string | null): string | null {
  const plain = (text ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, longestPayeeName)
    .toWellFormed();
  let name = plain.replace(/^[A-Z]{2,4} ?\* ?/, '');
  // Store numbers and references, one after another.
  for (let shorter = name; ; name = shorter) {
    shorter = withoutReference(name).trimEnd();
    if (shorter === name || !/\p{L}/u.test(shorter)) break;
  }
  if (/\p{Ll}/u.test(name)) return name;
  const small = name.toLowerCase();
  return (
    small.replaceAll(
      /(?<![\p{L}\p{N}’'])\p{L}|(?<=\p{L}['’])\p{L}{2}/gu,
      (start) => start.charAt(0).toUpperCase() + start.slice(1),
    ) || null
  );
}

/**
 * Takes off the last word if it holds a digit, from the first mark before one: "#118", "- 0042" or
 * the "-7" of "CAFE-7". Reads each character a few times at most, as the text comes from a file.
 */
function withoutReference(name: string): string {
  const isMark = (index: number) => ' #*-'.includes(name.charAt(index) || 'x');
  let start = name.length;
  let lastDigit = -1;
  while (start > 0 && /[\w#*-]/.test(name.charAt(start - 1))) {
    start--;
    if (lastDigit < 0 && /\d/.test(name.charAt(start))) lastDigit = start;
  }
  if (lastDigit < 0) return name;
  while (start > 0 && isMark(start - 1)) start--;
  while (start < lastDigit && !isMark(start)) start++;
  return start < lastDigit ? name.slice(0, start) : name;
}

/**
 * Finds the payee of a name, or of the bank's text, by its own name first and then by the others.
 * `isExact` is for names that the owner gave. Of the others, only those that are the same count then, as
 * a payee that was merged or renamed leaves its name as one of them.
 */
export function payeeFinder(db: Db, { isExact = false } = {}) {
  const { id, name, nameKey: key, defaultCategoryId } = payees;
  const all = db.select({ id, name, nameKey: key, defaultCategoryId }).from(payees).all();
  const byKey = byNameKey(all);
  const byId = new Map(all.map((payee) => [payee.id, payee]));
  const aliases = db
    .select()
    .from(payeeAliases)
    .all()
    .map((alias) => ({ ...alias, pattern: nameKey(alias.pattern) }));
  const earlier = new Map(
    aliases.flatMap(({ match, pattern, payeeId }) =>
      match === 'exact' ? [[pattern, payeeId] as const] : [],
    ),
  );
  return (name: string | null, text: string | null) => {
    const own = name === null ? undefined : byKey.get(nameKey(name));
    if (own) return own;
    if (isExact) return name === null ? undefined : byId.get(earlier.get(nameKey(name)) ?? '');
    const keys = [name, text].flatMap((value) => (value ? [nameKey(value)] : []));
    const alias = (['exact', 'starts_with', 'contains'] as const)
      .flatMap((match) => aliases.filter((alias) => alias.match === match))
      .find(({ match, pattern }) =>
        keys.some((key) =>
          match === 'exact'
            ? key === pattern
            : match === 'starts_with'
              ? key.startsWith(pattern)
              : key.includes(pattern),
        ),
      );
    return alias && byId.get(alias.payeeId);
  };
}

/** The names between the marks. One in quotation marks can hold the mark, and two of them are one. */
export function splitNames(text: string, mark: ';' | '>'): string[] {
  const names: string[] = [];
  let [name, isQuoted] = ['', false];
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (char === '"' && isQuoted && text.charAt(i + 1) === '"') {
      name += char;
      i++;
    } else if (char === '"' && (isQuoted || name.trim() === '')) isQuoted = !isQuoted;
    else if (char === mark && !isQuoted) {
      names.push(name);
      name = '';
    } else name += char;
  }
  // One that never closes is part of a name.
  const all = isQuoted ? text.split(mark) : [...names, name];
  return all.flatMap((name) => name.trim() || []);
}

/** The names of a category path. A slash and a colon only separate where " > " does not. */
export function splitPath(path: string): string[] {
  if (/(?:^|> ?)"/.test(path)) return splitNames(path, '>');
  const mark = path.includes('>') ? '>' : path.includes(':') ? ':' : ' / ';
  return path.split(mark).flatMap((name) => name.trim() || []);
}

/**
 * Finds a category by its whole path, or else by its last names when only one has them. In both, one
 * with the right key goes before one that looks the same, from when the space between words made
 * another name.
 */
export function categoryFinder(db: Db) {
  const all = db.select().from(categories).all();
  const byId = new Map(all.map((category) => [category.id, category]));
  const pathOf = (category: (typeof all)[number]): typeof all => {
    const parent = byId.get(category.parentId ?? '');
    return parent ? [...pathOf(parent), category] : [category];
  };
  const paths = all.map((category) => ({ id: category.id, path: pathOf(category) }));
  const find = (names: string[]) => {
    const keys = names.map(nameKey);
    const alike = paths.flatMap(({ id, path }) => {
      const last = path.slice(-keys.length);
      const isIt =
        path.length >= keys.length && last.every((at, i) => nameKey(at.name) === keys[i]);
      return isIt ? { id, path, old: last.filter((at, i) => at.nameKey !== keys[i]).length } : [];
    });
    /** Those with the fewest names from before. */
    const cleanest = (some: typeof alike) => {
      const fewest = Math.min(...some.map(({ old }) => old));
      return some.filter(({ old }) => old === fewest);
    };
    const [whole] = cleanest(alike.filter(({ path }) => path.length === names.length));
    if (whole) return whole.id;
    const matches = cleanest(alike);
    return matches.length === 1 ? matches[0]?.id : undefined;
  };
  return (path: string): string | null => find([path]) ?? find(splitPath(path)) ?? null;
}
