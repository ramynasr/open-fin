import type { ImportMapping } from '../../../shared/imports.ts';
import { maxFileRows } from '../../../shared/imports.ts';
import { refuseFile } from './decode.ts';
import type { ParsedRow, ParsedSource } from './parsed.ts';
import { detectDecimal, parseAmount, parseDate } from './values.ts';

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Only the entities every file may use. A file cannot define its own. */
const unescapeText = (text: string) =>
  text.replaceAll(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,4}));/gi, (all, decimal, hex, name) => {
    if (name) return entities[name.toLowerCase()] ?? all;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/**
 * The tags of a file with the text after each. SGML leaves values open and XML closes them. Reading
 * the text up to the next tag suits both. A closing tag has a name that starts with a slash.
 */
function* readTags(text: string): Generator<{ name: string; value: string }> {
  let end = text.indexOf('>');
  while (end >= 0) {
    // A stray "<" in the text before does not start the tag.
    const name = text.slice(text.lastIndexOf('<', end) + 1, end);
    const next = text.indexOf('>', end + 1);
    const stop = next < 0 ? text.length : text.lastIndexOf('<', next);
    if (/^\/?[\w.]{1,40}$/.test(name)) {
      yield { name: name.toUpperCase(), value: unescapeText(text.slice(end + 1, stop)).trim() };
    }
    end = next;
  }
}

/** The day a bank writes, in the bank's own time zone: `20260305120000[-5:EST]`. */
const readDay = (value: string | undefined) => parseDate(value?.slice(0, 8) ?? '', 'YMD');

/**
 * Reads bank and card statements from OFX and QFX files, in the SGML and the XML form. Investment
 * statements are left out.
 */
export function parseOfx(
  text: string,
  { negate = false, memoAsPayee = false }: Partial<Omit<ImportMapping, 'format'>> = {},
): ParsedSource {
  const found: { fields: Map<string, string>; statement: Statement }[] = [];
  const statements: Statement[] = [];
  let hasInvestments = false;
  let isInvestment = false;
  let statement: Statement | null = null;
  let fields: Map<string, string> | null = null;
  let section = '';
  for (const { name, value } of readTags(text)) {
    if (name === 'INVSTMTRS') isInvestment = hasInvestments = true;
    else if (name === '/INVSTMTRS') isInvestment = false;
    else if (isInvestment) continue;
    else if (name === 'STMTRS' || name === 'CCSTMTRS') {
      statement = { accountKey: '', currency: null, values: new Map() };
      statements.push(statement);
    } else if (name === '/STMTRS' || name === '/CCSTMTRS') statement = null;
    else if (!statement) continue;
    else if (name === 'STMTTRN') {
      fields = new Map();
      found.push({ fields, statement });
      if (found.length > maxFileRows) refuseFile('This file has too many transactions');
    } else if (name === '/STMTTRN') fields = null;
    else if (fields) {
      if (value && !fields.has(name)) fields.set(name, value);
    } else if (/^(?:BANKACCTFROM|CCACCTFROM|LEDGERBAL|AVAILBAL)$/.test(name)) section = name;
    else if (name === `/${section}`) section = '';
    else if (name === 'CURDEF') statement.currency = value.toUpperCase() || null;
    else if (name === 'ACCTID' && section.endsWith('ACCTFROM')) statement.accountKey = value;
    else if (section !== 'AVAILBAL') statement.values.set(name, value);
  }
  if (found.length === 0 && statements.every(({ values }) => !values.has('BALAMT'))) {
    const only = 'This file only has investments, which Open Fin does not import';
    refuseFile(hasInvestments ? only : 'There are no transactions in this file');
  }

  const decimal = detectDecimal(found.map(({ fields }) => fields.get('TRNAMT') ?? ''));
  const readMoney = (value: string | undefined) => {
    const amount = parseAmount(value ?? '', decimal);
    return amount && negate ? -amount : amount;
  };
  const rows = found.map(({ fields, statement }, index): ParsedRow => {
    const [name, memo] = [fields.get('NAME') ?? null, fields.get('MEMO') ?? null];
    const texts = [name, memo !== name && memo].filter(Boolean);
    return {
      line: index + 1,
      accountKey: statement.accountKey,
      currency: statement.currency,
      date: readDay(fields.get('DTPOSTED')),
      amount: readMoney(fields.get('TRNAMT')),
      description: texts.join(' ') || null,
      name: memoAsPayee ? (memo ?? name) : (name ?? memo),
      externalId: fields.get('FITID') ?? null,
      checkNumber: fields.get('CHECKNUM') ?? null,
      pending: false,
      category: null,
      tags: [],
      notes: null,
    };
  });
  return {
    rows,
    balances: statements.flatMap(({ accountKey, currency, values }) => {
      const date = readDay(values.get('DTASOF'));
      const balance = readMoney(values.get('BALAMT'));
      return date && balance !== null ? [{ accountKey, currency, date, balance }] : [];
    }),
    periods: statements.flatMap(({ accountKey, currency, values }) => {
      const [from, to] = [readDay(values.get('DTSTART')), readDay(values.get('DTEND'))];
      return from && to && from <= to ? [{ accountKey, currency, from, to }] : [];
    }),
    linesLeftOut: 0,
    hasInvestments,
    balanceDisagrees: false,
  };
}

interface Statement {
  accountKey: string;
  currency: string | null;
  /** Its own fields and those of its ledger balance. */
  values: Map<string, string>;
}
