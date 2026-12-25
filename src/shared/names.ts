/** What makes two names the same: "Été" and " ÉTÉ" are one, "Ete" is another. */
export const nameKey = (name: string): string => name.trim().normalize('NFC').toLowerCase();

/**
 * The columns that hold a name, for payees, tags and categories. SQLite can only ignore the case of
 * A to Z, so the key that keeps names unique is worked out here. Always write the two together.
 */
export const named = (name: string) => ({ name: name.trim(), nameKey: nameKey(name) });

/**
 * A name without what is easily left out: "Été" and "ETE" are alike. Marks only go from Latin
 * letters. In other scripts they make another word, as in "かき" and "かぎ".
 */
export const foldName = (name: string): string =>
  name
    .trim()
    .normalize('NFD')
    .replaceAll(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .toLowerCase();

/**
 * Text to search in, or for: without case or accents, so that "epicerie" finds "ÉPICERIE". A Greek
 * sigma becomes another small letter at the end of a word, which part of a word does not show.
 */
export const foldText = (text: string): string =>
  text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase().replaceAll('ς', 'σ');
