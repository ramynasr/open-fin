/** What makes two names the same: "Été" and "ÉTÉ" are one, "Ete" is another. */
export const nameKey = (name: string): string => name.normalize('NFC').toLowerCase();

/**
 * The columns that hold a name, for payees, tags and categories. SQLite can only ignore the case of
 * A to Z, so the key that keeps names unique is worked out here. Always write the two together.
 */
export function named(name: string) {
  const trimmed = name.trim();
  return { name: trimmed, nameKey: nameKey(trimmed) };
}

/** Text to search in, or for: without case or accents, so that "epicerie" finds "ÉPICERIE". */
export const foldText = (text: string): string =>
  text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase();
