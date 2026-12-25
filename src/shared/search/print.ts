import { type Filter, pickedIn, type RecordList, recordLists, tidyFilter } from '../filters.ts';
import { fileWord, kindWords, type StateName, states } from './fields.ts';
import type { SearchNames } from './names.ts';
import { isQuoteMark, quote, scan } from './scan.ts';
import { writeAmounts, writeDates } from './values.ts';

const isPlain = (name: string) =>
  /^[\p{L}\p{N}]\S*$/u.test(name) &&
  ![...name].some((char) => char === ',' || isQuoteMark(char)) &&
  name.toLowerCase() !== 'none';

/** How to write a record in a search, so that it is found again. */
export function writeName(names: SearchNames, list: RecordList, id: string): string {
  const name = names.textFor(list, id);
  if (name === null) return `#${id}`;
  return isPlain(name) ? name : quote(name);
}

/** Free text as it is when that reads as the same, or in quotation marks. */
function writeText(text: string): string {
  const { terms, words, problems } = scan(text);
  const isSafe =
    terms.length === 0 && problems.length === 0 && !words.some(({ isQuoted }) => isQuoted);
  return isSafe ? text : quote(text);
}

/** The search that means this filter. `parseSearch` reads it as the same filter again. */
export function printSearch(value: Filter, names: SearchNames): string {
  const filter = tidyFilter(value);
  const parts: string[] = [];
  if (filter.text) parts.push(writeText(filter.text));

  for (const [field, list] of Object.entries(recordLists)) {
    const write = (id: string) => writeName(names, list, id);
    const { wanted, left } = pickedIn(filter, list);
    for (const [sign, { ids, own, none }] of [['', wanted] as const, ['-', left] as const]) {
      const texts = [
        ...ids.map(write),
        ...own.map((id) => `=${write(id)}`),
        ...(none ? ['none'] : []),
      ];
      if (texts.length > 0) parts.push(`${sign}${field}:${texts.join(',')}`);
    }
  }

  parts.push(...writeAmounts(filter).map((amount) => `amount:${amount}`));
  if (filter.dates) parts.push(`date:${writeDates(filter.dates)}`);
  if (filter.kinds) parts.push(`kind:${filter.kinds.map((kind) => kindWords[kind]).join(',')}`);

  const { status, reviewed, flagged, direction, countsAs, inReports } = filter;
  const add = (name: StateName, isTrue: boolean | undefined) => {
    if (isTrue !== undefined) parts.push(`${isTrue ? 'is' : 'not'}:${name}`);
  };
  const isRefund =
    countsAs === states.refund.is.countsAs && direction === states.refund.is.direction;
  if (status) add(status, true);
  add('reviewed', reviewed);
  add('flagged', flagged);
  if (isRefund) add('refund', true);
  else {
    if (countsAs) add(countsAs === 'income' ? 'income' : 'spending', true);
    if (direction) add(direction, true);
  }
  add('in-reports', inReports);
  if (filter.hasFiles !== undefined) parts.push(`${filter.hasFiles ? '' : '-'}has:${fileWord}`);
  return parts.join(' ');
}
