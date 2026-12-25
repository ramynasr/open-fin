import { type ImportMapping, type ImportQuestion, maxFileRows } from '../../../shared/imports.ts';
import { refuseFile } from './decode.ts';
import { keyShower } from './keys.ts';
import type { ParsedRow, ParsedSource } from './parsed.ts';
import { parseDate, parseOfxAmount, parseOfxBalance } from './values.ts';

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
 * and is a question only when the type of the transaction says otherwise, or when the mapping turns it
 * round.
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
    } else if (/^(?:\/STMTTRN|\/BANKTRANLIST|LEDGERBAL)$/.test(name)) {
      // Whether or not the last transaction was closed, what follows is not part of it.
      fields = null;
      section = name === 'LEDGERBAL' ? name : '';
    } else if (fields) {
      if (/CURRENCY$/.test(name)) part = name;
      const key = name === 'CURSYM' ? `${part}.${name}` : name;
      if (value && !fields.has(key)) fields.set(key, value);
    } else if (/^(?:BANKACCTFROM|CCACCTFROM|AVAILBAL|BALLIST)$/.test(name)) section = name;
    else if (name === `/${section}`) section = '';
    else if (name === 'CURDEF') statement.currency = value.toUpperCase() || null;
    else if (name === 'ACCTID' && section.endsWith('ACCTFROM')) statement.accountKey = value;
    else if (/^(?:BALAMT|DTASOF)$/.test(name)) {
      if (section === 'LEDGERBAL') statement.values.set(name, value);
      else if (section === 'AVAILBAL') statement.values.set(`${section}.${name}`, value);
    } else if (/^DT/.test(name)) statement.values.set(name, value);
  }
  // What is missing could be rows, the end of an amount or another account.
  if (statement || !isWhole)
    refuseFile('This file stops in the middle. Download it from your bank again');
  if (found.length === 0 && statements.every(({ values }) => !values.has('BALAMT'))) {
    const only = 'This file only has investments, which Open Fin does not import';
    refuseFile(hasInvestments ? only : 'There are no transactions in this file');
  }

  const turn = (amount: number | null) => (amount && negate ? -amount : amount);
  const keyOf = keyShower();
  for (const own of statements) own.accountKey = keyOf(own.accountKey);
  const rows = found.map(({ fields, statement }, index): ParsedRow => {
    const [name, memo] = [fields.get('NAME') ?? null, fields.get('MEMO') ?? null];
    const texts = [name, memo !== name && memo].filter(Boolean);
    return {
      line: index + 1,
      accountKey: statement.accountKey,
      // CURRENCY says that the amount was not converted, and ORIGCURRENCY that it was.
      currency: fields.get('CURRENCY.CURSYM')?.toUpperCase() ?? statement.currency,
      date: readDay(fields.get('DTPOSTED')),
      amount: turn(parseOfxAmount(fields.get('TRNAMT') ?? '')),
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
  const questions: ImportQuestion[] = [];
  const unread = rows.filter(({ date, amount }) => date === null || amount === null);
  if (unread.length > 0) {
    const lines = unread.slice(0, 50).map(({ line }) => line);
    questions.push({ about: 'rows', reason: 'unread', lines, rows: unread.length });
  }
  const wayOf = ({ line }: ParsedRow) =>
    typeWays[found[line - 1]?.fields.get('TRNTYPE')?.toUpperCase() ?? ''];
  const isAgainst = (row: ParsedRow) => {
    const way = wayOf(row);
    return !!row.amount && way !== undefined && Math.sign(row.amount) !== way;
  };
  const accounts = Map.groupBy(rows, (row) => JSON.stringify([row.accountKey, row.currency]));
  for (const own of accounts.values()) {
    const [{ accountKey, currency }] = own as [ParsedRow];
    const against = own.filter(isAgainst);
    // The format says what a sign means, so only a mapping that turns it round has to be asked for.
    const moved = negate ? own.filter(({ amount }) => amount) : against;
    if (moved.length === 0) continue;
    const lines = (against.length > 0 ? against : moved).slice(0, 2).map(({ line }) => line);
    const reason = against.length > 0 ? 'contradicted' : 'unproven';
    const account = { accountKey, currency };
    questions.push({ about: 'sign', reason, account, lines, rows: moved.length });
  }
  return {
    questions,
    rows,
    balances: statements.flatMap(({ accountKey, currency, values }) => {
      const read = (section = '') => {
        const date = readDay(values.get(`${section}DTASOF`));
        const balance = turn(parseOfxBalance(values.get(`${section}BALAMT`) ?? ''));
        return date && balance !== null ? { accountKey, currency, date, balance } : null;
      };
      const known = read();
      if (known) return [known];
      // Not kept, but the owner is told why.
      const available = read('AVAILBAL.');
      return available ? [{ ...available, isAvailable: true as const }] : [];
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
  /** Its own fields and those of its balances. */
  values: Map<string, string>;
}
