import {
  type Filter,
  hasRecords,
  joinPicked,
  longestText,
  noRecords,
  type Picked,
  pickedIn,
  type RecordList,
  recordLists,
  tidyFilter,
  tooMuchFor,
  withPicked,
} from '../filters.ts';
import { idSchema } from '../ids.ts';
import { type CategoryKind, categoryKinds } from '../lists.ts';
import {
  fields,
  fileWord,
  isField,
  isFileWord,
  isRecordField,
  readKind,
  readState,
  states,
} from './fields.ts';
import type { SearchNames } from './names.ts';
import { type Problem, scan, type Term, type Value } from './scan.ts';
import { readAmounts, readDates } from './values.ts';

export interface Search {
  /** What the search says, without the parts that are a problem. */
  filter: Filter;
  /** In the order they are in the text. A search with any must not be run. */
  problems: Problem[];
}

/** What a search is read with. */
export interface SearchContext {
  names: SearchNames;
  today: string;
  /** The page is about one account already, so a search on it cannot name any. */
  isOneAccount?: boolean;
}

const lists = Object.values(recordLists);
const textOf = ({ lead, quoted }: Value) => lead + (quoted ?? '');

/**
 * Reads what is typed in the search box, for example `tea category:groceries amount:>50`. It takes
 * any text at all. What it does not understand is a problem, never just left out or searched for.
 */
export function parseSearch(text: string, { names, today, isOneAccount }: SearchContext): Search {
  const { terms, words, problems } = scan(text);
  let filter: Filter = {};
  const report = ({ start, end }: { start: number; end: number }, message: string) => {
    problems.push({ start, end, message });
  };

  /** Adds parts to the filter, unless it says something else already. */
  function add(term: Term, parts: Filter) {
    const keys = Object.keys(parts) as (keyof Filter)[];
    const isOther = (key: keyof Filter) =>
      filter[key] !== undefined && JSON.stringify(filter[key]) !== JSON.stringify(parts[key]);
    if (keys.some(isOther)) report(term, 'This contradicts something before it.');
    else filter = { ...filter, ...parts };
  }

  function addRecords(term: Term, list: RecordList, picked: Picked, isLeft: boolean) {
    const { wanted, left } = pickedIn(filter, list);
    if (isLeft) filter = withPicked(filter, list, { wanted, left: joinPicked(left, picked) });
    else if (hasRecords(wanted)) {
      report(
        term,
        'The search says this once already. For either of two, put a comma between them.',
      );
    } else filter = withPicked(filter, list, { wanted: picked, left });
  }

  function readRecord(field: keyof typeof recordLists, value: Value): Picked | null {
    const list = recordLists[field];
    const isOwn = list === 'categories' && value.lead.startsWith('=');
    const lead = isOwn ? value.lead.slice(1) : value.lead;
    const name = lead + (value.quoted ?? '');
    const found = (id: string) => ({ ...noRecords, [isOwn ? 'own' : 'ids']: [id] });
    const fail = (message: string) => {
      report(value, message);
      return null;
    };
    if (value.quoted !== null && lead) return fail('Put all of the name in quotation marks.');
    if (!name.trim()) {
      return fail(
        `Write ${field === 'account' ? 'an' : 'a'} ${field} here, without a space before it.`,
      );
    }
    if (value.quoted === null) {
      if (!isOwn && lead.toLowerCase() === 'none' && list !== 'accounts') {
        return { ...noRecords, none: true };
      }
      if (lead.startsWith('#')) {
        const id = lead.slice(1);
        return idSchema.safeParse(id).success ? found(id) : fail('This is not the id of a record.');
      }
    }
    const [id, ...others] = names.find(list, name);
    if (!id) return fail(`No ${field} is called “${name}”.`);
    if (others.length === 0) return found(id);
    return fail(
      list === 'categories'
        ? `Several categories are called “${name}”. Put the one above it in front: "Food > ${name}".`
        : `Several ${list} are called “${name}”. Pick one from the suggestions.`,
    );
  }

  function readTerm(term: Term) {
    const { field, isNegated } = term;
    if (!isField(field)) {
      const known = Object.keys(fields).join(', ');
      const message = `There is no field “${field}”. There is ${known}. To search for this text, put it in quotation marks.`;
      report(term, message);
      return;
    }
    if (field === 'account' && isOneAccount) {
      report(term, 'This page has one account. Look in others on the Transactions page.');
      return;
    }
    const values = term.values.filter(({ isBroken }) => !isBroken);
    const [value] = values;
    if (!value) return;
    if (isRecordField(field)) {
      const found = values.map((item) => readRecord(field, item)).filter((item) => item !== null);
      const picked = found.reduce(joinPicked, noRecords);
      if (hasRecords(picked)) addRecords(term, recordLists[field], picked, isNegated);
      return;
    }
    if (field === 'is' || field === 'not') {
      const state = readState(textOf(value));
      const isTrue = (field === 'is') !== isNegated;
      const parts = isTrue ? state?.is : state?.not;
      if (values.length > 1) report(term, 'Write one state at a time: is:pending is:flagged.');
      else if (!state) {
        const known = Object.keys(states).join(', ');
        report(value, `There is no state “${textOf(value)}”. There is ${known}.`);
      } else if (!parts) report(term, 'The opposite of this is not something to search for.');
      else {
        const list = lists.find((name) => hasRecords(joinPicked(...both(pickedIn(parts, name)))));
        if (list) addRecords(term, list, { ...noRecords, none: true }, !isTrue);
        else add(term, parts);
      }
      return;
    }
    if (field === 'has') {
      const other = values.find((item) => !isFileWord(textOf(item)));
      if (other) report(other, `Write has:${fileWord}, for what has files.`);
      else add(term, { hasFiles: !isNegated });
      return;
    }
    if (field === 'kind') {
      const kinds = values.map((item) => {
        const kind = readKind(textOf(item));
        if (!kind) report(item, 'Write income, spending or transfer.');
        return kind;
      });
      const wanted = categoryKinds.filter(
        (kind: CategoryKind) => kinds.includes(kind) !== isNegated,
      );
      if (kinds.includes(undefined)) return;
      if (wanted.length === 0) report(term, 'This leaves out everything.');
      else add(term, { kinds: wanted });
      return;
    }
    if (isNegated) {
      report(term, `A minus sign does not work with “${field}”. Write the ${field}s you want.`);
      return;
    }
    if (field === 'date') {
      const dates = readDates(textOf(value), today);
      if (dates && filter.dates) {
        report(term, 'Write one date. A range has both ends: 2026-01-15..2026-02-10.');
      } else if (dates) add(term, { dates });
      else {
        const message =
          'Not a date or period. Try this-month, last-3-months, 2026-03 or 2026-01-15..2026-02-10.';
        report(value, message);
      }
      return;
    }
    const sizes = readAmounts(textOf(value));
    if (!sizes) {
      report(
        value,
        /^[<>=]*\s*[-+\u2212(]/.test(textOf(value))
          ? 'An amount is a size here, without a sign. Add is:in or is:out for which way it went.'
          : 'Not an amount. Try 50, >50, <=20 or 50..100.',
      );
      return;
    }
    const minAmount = Math.max(filter.minAmount ?? 0, sizes.minAmount ?? 0);
    const maxAmount = Math.min(filter.maxAmount ?? Infinity, sizes.maxAmount ?? Infinity);
    if (minAmount > maxAmount) report(term, 'This contradicts something before it.');
    else {
      filter = {
        ...filter,
        ...((filter.minAmount ?? sizes.minAmount) !== undefined && { minAmount }),
        ...(maxAmount !== Infinity && { maxAmount }),
      };
    }
  }

  for (const term of terms) readTerm(term);

  const [first, last] = [words[0], words.at(-1)];
  if (first && last) {
    const run = { start: first.start, end: last.end };
    const isApart = terms.some(({ start }) => start > run.start && start < run.end);
    const isMixed = words.length > 1 && words.some(({ isQuoted }) => isQuoted);
    const found = (first.isQuoted ? first.text : text.slice(run.start, run.end)).trim();
    if (isApart || isMixed) {
      report(run, 'Words are found as one piece of text, so write them together in one place.');
    } else if (!found) report(run, 'There is nothing between the quotation marks.');
    else if (found.length > longestText) {
      report(run, `This text is too long. ${longestText} characters is the most.`);
    } else filter.text = found;
  }

  // The text has been checked, so this is about the records.
  const tooMuch = tooMuchFor(filter);
  if (tooMuch) report({ start: 0, end: text.length }, `${tooMuch}.`);
  return {
    filter: tidyFilter(filter),
    problems: problems.sort((a, b) => a.start - b.start || a.end - b.end),
  };
}

const both = ({ wanted, left }: { wanted: Picked; left: Picked }) => [wanted, left] as const;
