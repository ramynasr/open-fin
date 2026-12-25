import type { Db } from '../../../db/client.ts';
import { categories, payeeAliases, payees } from '../../../db/schema/index.ts';
import { nameKey } from '../../../shared/names.ts';

/**
 * A payee suggested by the bank's text: without the mark of a payment processor in front and the
 * numbers behind, and not in capitals. The bank's text itself is kept elsewhere.
 */
export function cleanPayee(text: string | null): string | null {
  const plain = (text ?? '').replaceAll(/\s+/g, ' ').trim().slice(0, 200);
  let name = plain.replace(/^[A-Z]{2,4} ?\* ?/, '');
  // Store numbers and references, one after another.
  for (let shorter = name; ; name = shorter) {
    shorter = name.replace(/[ #*-]+[\w#*-]*\d[\w#*-]*$/, '').trimEnd();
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

/** Finds the payee of a name, or of the bank's text, by its own name first and then by the others. */
export function payeeFinder(db: Db) {
  const { id, name, nameKey: key, defaultCategoryId } = payees;
  const all = db.select({ id, name, key, defaultCategoryId }).from(payees).all();
  const byKey = new Map(all.map((payee) => [payee.key, payee]));
  const byId = new Map(all.map((payee) => [payee.id, payee]));
  const aliases = db
    .select()
    .from(payeeAliases)
    .all()
    .map((alias) => ({ ...alias, pattern: nameKey(alias.pattern) }));
  return (name: string | null, text: string | null) => {
    const own = name === null ? undefined : byKey.get(nameKey(name));
    if (own) return own;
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

/** The names of a category path. A slash and a colon only separate where " > " does not. */
export function splitPath(path: string): string[] {
  const mark = path.includes('>') ? '>' : path.includes(':') ? ':' : ' / ';
  return path.split(mark).flatMap((name) => name.trim() || []);
}

/** Finds a category by its whole path, or by its last names when only one has them. */
export function categoryFinder(db: Db) {
  const all = db.select().from(categories).all();
  const byId = new Map(all.map((category) => [category.id, category]));
  const pathOf = ({ nameKey, parentId }: (typeof all)[number]): string[] => {
    const parent = byId.get(parentId ?? '');
    return parent ? [...pathOf(parent), nameKey] : [nameKey];
  };
  const paths = all.map((category) => ({ id: category.id, path: pathOf(category) }));
  const find = (names: string[]) => {
    const matches = paths.filter(({ path }) =>
      names.every((name, index) => path[path.length - names.length + index] === nameKey(name)),
    );
    const whole = matches.find(({ path }) => path.length === names.length);
    return whole?.id ?? (matches.length === 1 ? matches[0]?.id : undefined);
  };
  return (path: string): string | null => find([path]) ?? find(splitPath(path)) ?? null;
}
