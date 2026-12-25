import { type ImportMapping, type ImportQuestion, maxFileRows } from '../../../shared/imports.ts';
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
    // Half of a pair is no character, and the database would keep something else.
    return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code).toWellFormed() : all;
  });

/**
 * The tags of a file with the text after each. SGML leaves values open and XML closes them. Reading
 * the text up to the next tag suits both. A closing tag has a name that starts with a slash. What
 * does not look like a tag is text, and the pattern reads every character once.
 */
function* readTags(text: string): Generator<{ name: string; value: string }> {
  let open: { name: string; from: number } | null = null;
  const valueTo = (end?: number) =>
    open && { name: open.name, value: unescapeText(text.slice(open.from, end)).trim() };
  for (const { 0: tag, 1: name = '', index } of text.matchAll(/<([^<>]*)>/g)) {
    if (!/^\/?[\w.]{1,40}$/.test(name)) continue;
    const before = valueTo(index);
    if (before) yield before;
    open = { name: name.toUpperCase(), from: index + tag.length };
  }
  const last = valueTo();
  if (last) yield last;
}

/** The text of CDATA sections as plain text, so that what looks like a tag in it is not read as one. */
function unwrapData(text: string): string {
  const [before = '', ...sections] = text.split('<![CDATA[');
  const plain = sections.map((section) => {
    const end = section.indexOf(']]>');
    if (end < 0) return section;
    const inner = section.slice(0, end).replaceAll('&', '&amp;');
    return inner.replaceAll('<', '&lt;').replaceAll('>', '&gt;') + section.slice(end + 3);
  });
  return before + plain.join('');
}

/**
 * The types that say which way the money goes. The specification leaves the others, such as `ATM`,
 * `POS` and `INT`, to the sign.
 */
const typeWays: Record<string, 1 | -1> = {
  ...{ CREDIT: 1, DEP: 1, DIRECTDEP: 1 },
  ...{ DEBIT: -1, DIRECTDEBIT: -1, CHECK: -1, FEE: -1, SRVCHG: -1 },
};

/** The day a bank writes, in the bank's own time zone: `20260305120000[-5:EST]`. */
const readDay = (value: string | undefined) => parseDate(value?.slice(0, 8) ?? '', 'YMD');

/**
 * Reads bank and card statements from OFX and QFX files, in the SGML and the XML form. Investment
 * statements are left out. The specification defines the sign of an amount, so it is taken as it is,
 * and is a question only when the type of the transaction says otherwise.
 */
export function parseOfx(
  text: string,
  { negate = false, memoAsPayee = false }: Partial<Omit<ImportMapping, 'format'>> = {},
): ParsedSource & { questions: ImportQuestion[] } {
  const found: { fields: Map<string, string>; statement: Statement }[] = [];
  const statements: Statement[] = [];
  let hasInvestments = false;
  let isInvestment = false;
  let statement: Statement | null = null;
  let fields: Map<string, string> | null = null;
  let section = '';
  // Within a transaction, the part that a currency is given in.
  let part = '';
  let isWhole = false;
  for (const { name, value } of readTags(unwrapData(text))) {
    if (name === '/OFX') isWhole = true;
    else if (name === 'INVSTMTRS') isInvestment = hasInvestments = true;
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
      if (/CURRENCY$/.test(name)) part = name;
      const key = name === 'CURSYM' ? `${part}.${name}` : name;
      if (value && !fields.has(key)) fields.set(key, value);
    } else if (/^(?:BANKACCTFROM|CCACCTFROM|LEDGERBAL|AVAILBAL|BALLIST)$/.test(name))
      section = name;
    else if (name === `/${section}`) section = '';
    else if (name === 'CURDEF') statement.currency = value.toUpperCase() || null;
    else if (name === 'ACCTID' && section.endsWith('ACCTFROM')) statement.accountKey = value;
    else if (/^(?:BALAMT|DTASOF)$/.test(name) ? section === 'LEDGERBAL' : /^DT/.test(name)) {
      statement.values.set(name, value);
    }
  }
  // What is missing could be rows, the end of an amount or another account.
  if (statement || !isWhole)
    refuseFile('This file stops in the middle. Download it from your bank again');
  if (found.length === 0 && statements.every(({ values }) => !values.has('BALAMT'))) {
    const only = 'This file only has investments, which Open Fin does not import';
    refuseFile(hasInvestments ? only : 'There are no transactions in this file');
  }

  const { decimal } = detectDecimal(found.map(({ fields }) => fields.get('TRNAMT') ?? ''));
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
      // CURRENCY says that the amount was not converted, and ORIGCURRENCY that it was.
      currency: fields.get('CURRENCY.CURSYM')?.toUpperCase() ?? statement.currency,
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
  const against = rows.filter(({ amount }, index) => {
    const way = typeWays[found[index]?.fields.get('TRNTYPE')?.toUpperCase() ?? ''];
    return amount && way && Math.sign(amount) !== way;
  });
  const lines = against.slice(0, 2).map(({ line }) => line);
  return {
    questions:
      against.length > 0
        ? [{ about: 'sign', reason: 'contradicted', lines, rows: against.length }]
        : [],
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
