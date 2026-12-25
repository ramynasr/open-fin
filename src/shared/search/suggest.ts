import { recordLists } from '../filters.ts';
import { categoryKinds } from '../lists.ts';
import { foldText } from '../names.ts';
import { fields, fileWord, isField, isRecordField, kindWords, states } from './fields.ts';
import { pathKey } from './names.ts';
import type { SearchContext } from './parse.ts';
import { writeName } from './print.ts';
import { scan } from './scan.ts';
import { datesToOffer } from './values.ts';

export interface Suggestion {
  label: string;
  detail?: string;
  /** The whole search with this in it, and where to go on typing. */
  text: string;
  caret: number;
}

const most = 8;

/** Ways to complete what the caret is at the end of, or in. Best first, and few. */
export function suggest(
  text: string,
  caret: number,
  { names, today, isOneAccount }: SearchContext,
): Suggestion[] {
  const { terms, words } = scan(text);
  /** Puts something in place of a part of the search. A finished term gets a space after it. */
  const replace = (start: number, end: number, insert: string, isFinished: boolean) => {
    const before = text.slice(0, start) + insert + (isFinished ? ' ' : '');
    const after = isFinished ? text.slice(end).trimStart() : text.slice(end);
    return { text: before + after, caret: before.length };
  };
  /** Those that contain what is typed, first those that start with it. None once it is complete. */
  const matching = <Item>(items: Item[], typed: string, nameOf: (item: Item) => string) => {
    const wanted = pathKey(typed, foldText).trim();
    const found = items
      .map((item) => ({ item, name: pathKey(nameOf(item), foldText) }))
      .filter(({ name }) => name.includes(wanted));
    if (found.filter(({ name }) => name === wanted).length === 1) return [];
    const isFirst = ({ name }: { name: string }) => Number(name.startsWith(wanted));
    return found
      .toSorted((a, b) => isFirst(b) - isFirst(a))
      .slice(0, most)
      .map(({ item }) => item);
  };

  const word = words.find(({ start, end }) => start <= caret && caret <= end);
  if (word && !word.isQuoted) {
    const typed = text.slice(word.start, caret);
    const starts = (name: string) =>
      name.startsWith(typed.toLowerCase()) && !(isOneAccount && name === 'account');
    return [
      ...Object.entries(fields)
        .filter(([name]) => starts(name))
        .map(([name, detail]) => ({
          label: `${name}:`,
          detail,
          ...replace(word.start, word.end, `${name}:`, false),
        })),
      ...Object.entries(states)
        .filter(([name]) => starts(name))
        .map(([name, { label }]) => ({
          label: `is:${name}`,
          detail: label,
          ...replace(word.start, word.end, `is:${name}`, true),
        })),
    ].slice(0, most);
  }

  const term = terms.find(({ start, end }) => start <= caret && caret <= end);
  const value = term?.values.findLast(({ start }) => start <= caret);
  if (!term || !value || caret > value.end || !isField(term.field)) return [];
  const { field } = term;
  if (isOneAccount && field === 'account') return [];
  const simple = (items: { name: string; detail?: string }[]) =>
    matching(items, value.lead, ({ name }) => name).map(({ name, detail }) => ({
      label: name,
      ...(detail && { detail }),
      ...replace(value.start, value.end, name, true),
    }));

  if (isRecordField(field)) {
    const list = recordLists[field];
    const own = list === 'categories' && value.lead.startsWith('=') ? '=' : '';
    const typed = value.lead.slice(own.length) + (value.quoted ?? '');
    const isLast = value === term.values.at(-1);
    const shown = names.records[list].filter(({ hidden }) => !hidden);
    const picked = matching(shown, typed, ({ name, path }) =>
      // With the mark between them typed, the names above count as well.
      typed.includes('>') ? path : name,
    );
    return picked.map(({ id, name, path }) => ({
      label: name,
      // Only what is above it.
      ...(path !== name && { detail: path.slice(0, -` > ${name}`.length) }),
      ...replace(value.start, value.end, own + writeName(names, list, id), isLast),
    }));
  }
  if (field === 'date') return simple(datesToOffer(today).map((name) => ({ name })));
  if (field === 'kind') return simple(categoryKinds.map((kind) => ({ name: kindWords[kind] })));
  if (field === 'has') return simple([{ name: fileWord }]);
  if (field === 'amount') return [];
  return simple(
    Object.entries(states)
      .filter(([, state]) => field === 'is' || 'not' in state)
      .map(([name, { label }]) => ({
        name,
        detail: field === 'is' ? label : `Not: ${label.toLowerCase()}`,
      })),
  );
}
