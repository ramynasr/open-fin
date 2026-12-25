import type { RecordList } from '../filters.ts';
import { foldName, nameKey } from '../names.ts';
import type { Reference } from '../reference.ts';

export interface NamedRecord {
  id: string;
  /** For a category with the ones above it: "Food > Groceries". */
  path: string;
  name: string;
  /** Closed accounts and hidden records. Any visible one that a text can mean goes first. */
  hidden: boolean;
}

/** Turns the names in a search into records, and back. Make it once per reference data. */
export interface SearchNames {
  records: Record<RecordList, NamedRecord[]>;
  /** Every record the text can mean, which is one when all is well. */
  find: (list: RecordList, text: string) => string[];
  /** The shortest text that means this record and no other, or null. */
  textFor: (list: RecordList, id: string) => string | null;
}

export type NameSource = Pick<Reference, 'accounts' | 'categories' | 'tags' | 'payees'>;

/** Categories can be written with or without spaces around the mark between them. */
export const pathKey = (text: string, key: (name: string) => string) =>
  text
    .split('>')
    .map((part) => key(part.trim()))
    .join('>');

export function searchNames({ accounts, categories, tags, payees }: NameSource): SearchNames {
  const visible = <Item extends { id: string; name: string }>(item: Item) => ({
    ...item,
    path: item.name,
    hidden: false,
  });
  const paths = new Map<string, string>();
  const records: Record<RecordList, NamedRecord[]> = {
    accounts: accounts.map((item) => ({ ...visible(item), hidden: item.closed || item.hidden })),
    // Each one follows its parent.
    categories: categories.map((item) => {
      const above = item.parentId && paths.get(item.parentId);
      const path = above ? `${above} > ${item.name}` : item.name;
      paths.set(item.id, path);
      return { ...visible(item), path, hidden: item.hidden };
    }),
    tags: tags.map(visible),
    payees: payees.map(visible),
  };

  // From the closest way to match to the loosest: the first that finds anything counts.
  const ways = [nameKey, foldName].flatMap((key) =>
    (['path', 'name'] as const).map((part) => ({
      part,
      key: (text: string) => pathKey(text, key),
    })),
  );
  const index = (list: RecordList) =>
    ways.map(({ part, key }) => ({
      key,
      found: Map.groupBy(records[list], (item) => key(item[part])),
    }));
  const indexes = {
    accounts: index('accounts'),
    categories: index('categories'),
    tags: index('tags'),
    payees: index('payees'),
  };
  const byId = {
    accounts: new Map(records.accounts.map((item) => [item.id, item])),
    categories: new Map(records.categories.map((item) => [item.id, item])),
    tags: new Map(records.tags.map((item) => [item.id, item])),
    payees: new Map(records.payees.map((item) => [item.id, item])),
  };

  const find = (list: RecordList, text: string): string[] => {
    // Every way among the visible ones first: a hidden one with the very name must not win unseen.
    for (const isHidden of [false, true]) {
      for (const { key, found } of indexes[list]) {
        const items = found.get(key(text))?.filter(({ hidden }) => hidden === isHidden) ?? [];
        if (items.length > 0) return items.map(({ id }) => id);
      }
    }
    return [];
  };
  return {
    records,
    find,
    textFor(list, id) {
      const item = byId[list].get(id);
      const texts = item ? [item.name, item.path] : [];
      return (
        texts.find((text) => {
          const found = find(list, text);
          return found.length === 1 && found[0] === id;
        }) ?? null
      );
    },
  };
}
