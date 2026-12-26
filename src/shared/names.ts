/** A name as it is saved. A page shows any space between two words as one, so more would be lost on it. */
export const tidyName = (name: string): string => name.replaceAll(/\s+/g, ' ').trim();

/** What makes two names the same: "Été" and " ÉTÉ" are one, "Ete" is another. */
export const nameKey = (name: string): string => tidyName(name).normalize('NFC').toLowerCase();

/**
 * The columns that hold a name, for payees, tags and categories. SQLite can only ignore the case of
 * A to Z, so the key that keeps names unique is worked out here. Always write the two together.
 */
export const named = (name: string) => ({ name: tidyName(name), nameKey: nameKey(name) });

/**
 * A name without what is easily left out: "Été" and "ETE" are alike. Marks only go from Latin
 * letters. In other scripts they make another word, as in "かき" and "かぎ".
 */
export const foldName = (name: string): string =>
  tidyName(name)
    .normalize('NFD')
    .replaceAll(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .toLowerCase();

/** Whether one of two names is taken once the other is there, as the server refuses them. */
export const isSameName = (one: string, other: string): boolean =>
  foldName(one) === foldName(other);

/**
 * Text to search in, or for: without case or accents, so that "epicerie" finds "ÉPICERIE". A Greek
 * sigma becomes another small letter at the end of a word, which part of a word does not show.
 */
export const foldText = (text: string): string =>
  text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase().replaceAll('ς', 'σ');

/** Text as rules and searches compare it: without case, accents or more than one space at a time. */
export const matchText = (text: string): string => tidyName(foldText(text));
