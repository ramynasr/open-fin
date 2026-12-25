import { describe, expect, it } from 'vitest';
import type { AccountKind } from '../../../shared/accounts.ts';
import { parseCsv, readTable } from './csv.ts';
import { detectCsv } from './detect.ts';

const today = '2026-12-01';

/** The same numbers in every run. */
function createRandom(seed: string) {
  let state = [...seed].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) >>> 0, 7);
  const next = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  return {
    int,
    chance: (share: number) => next() < share,
    pick: <T>(list: T[]) => list[int(0, list.length - 1)] as T,
  };
}

/** What a file says once it is read as detected. */
function read(text: string, kind?: AccountKind) {
  const { mapping, questions } = detectCsv(text, today, kind);
  const parsed = parseCsv(readTable(text, mapping.delimiter), mapping);
  return { ...parsed, mapping, questions, amounts: parsed.rows.map(({ amount }) => amount) };
}
const file = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('the sign of an amount', () => {
  it('follows the balance, also one that ends at zero', () => {
    const { amounts, questions, balances } = read(
      file(
        'Date,Description,Amount,Balance',
        '2026-01-02,PAYROLL,100.00,100.00',
        '2026-01-03,HYDRO,-60.00,40.00',
        '2026-01-04,GROCER,-40.00,0.00',
      ),
      'cash',
    );
    expect(amounts).toEqual([10_000, -6000, -4000]);
    expect(questions).toEqual([]);
    expect(balances).toMatchObject([{ date: '2026-01-04', balance: 0 }]);
  });

  it('is asked for a card, where both ways of writing it look alike', () => {
    const rows = ['2026-01-02,CAFE,5.00', '2026-01-03,GROCER,7.00', '2026-01-04,PAYMENT,-12.00'];
    const plain = file('Date,Description,Amount', ...rows);
    expect(read(plain, 'credit')).toMatchObject({
      ...{ amounts: [-500, -700, 1200], questions: ['sign'] },
    });
    const balances = ['5.00', '12.00', '0.00'].map((balance, i) => `${rows[i]},${balance}`);
    const owed = file('Date,Description,Amount,Balance', ...balances);
    expect(read(owed, 'credit').questions).toEqual(['sign']);
    // Mostly payments, with the signs as they should be.
    const paid = file(
      'Date,Description,Amount',
      ...['2026-01-02,PAYMENT,5.00', '2026-01-03,PAYMENT,7.00', '2026-01-04,CAFE,-2.00'],
    );
    expect(read(paid, 'credit').questions).toEqual(['sign']);
  });

  it('is asked while nobody said what kind of account it is', () => {
    const rows = Array.from({ length: 9 }, (_, i) => `2026-01-0${i + 1},SHOP ${i},${i + 1}.50`);
    const { questions } = read(file('Date,Name,Amount', ...rows, '2026-01-10,PAYMENT,-40.00'));
    expect(questions).toEqual(['sign']);
  });

  it('is asked when most of an account would be money in, or all of it', () => {
    const rows = ['2026-01-02,A,5.00', '2026-01-03,B,7.00', '2026-01-04,C,-9.00'];
    expect(read(file('Date,Name,Amount', ...rows), 'cash').questions).toEqual(['sign']);
    expect(read(file('Date,Name,Amount', ...rows.slice(0, 2)), 'cash').questions).toEqual(['sign']);
  });

  it('is asked when the balance does not follow the amounts', () => {
    const text = file(
      'Date,Name,Amount,Balance',
      ...['2026-01-02,A,-5.00,3.00', '2026-01-03,B,-7.00,90.00', '2026-01-04,C,-1.00,4.00'],
    );
    expect(read(text, 'cash')).toMatchObject({ questions: ['sign'], balances: [] });
  });

  it('comes from the dates when equal amounts fit the balance both ways', () => {
    const rows = [
      ...['2026-01-06,TRANSIT,20.00,40.00', '2026-01-05,TRANSIT,20.00,60.00'],
      '2026-01-04,TRANSIT,20.00,80.00',
    ];
    const header = 'Date,Description,Amount,Balance';
    expect(read(file(header, ...rows), 'cash')).toMatchObject({
      ...{ amounts: [-2000, -2000, -2000], questions: [] },
      balances: [{ date: '2026-01-06', balance: 4000 }],
    });
    const sameDay = rows.map((row) => row.replace(/^[\d-]+/, '2026-01-05'));
    expect(read(file(header, ...sameDay), 'cash')).toMatchObject({
      ...{ questions: ['sign'], balances: [], balanceDisagrees: false },
    });
  });
});

describe('two columns for the amount', () => {
  const swapped = ['01/05/2026,PAYROLL,50.00,,150.00', '01/16/2026,GROCER,,12.00,138.00'];

  it('without names are told apart by the balance', () => {
    expect(read(file(...swapped), 'cash')).toMatchObject({
      ...{ amounts: [5000, -1200], questions: [] },
      balances: [{ balance: 13_800 }],
    });
    expect(read(file(...swapped), 'credit').questions).toEqual(['sign']);
  });

  it('without names or a balance are a question', () => {
    const rows = swapped.map((row) => row.replace(/,[^,]+$/, ''));
    expect(read(file(...rows), 'cash').questions).toEqual(['sign']);
    const zeros = ['2026-01-05,PAYROLL,50.00,0.00', '2026-01-16,GROCER,0.00,12.00'];
    const { mapping, questions } = read(file(...zeros), 'cash');
    expect(mapping.amount).toMatchObject({ kind: 'debitCredit' });
    expect(questions).toEqual(['sign']);
  });

  it('are asked about when the balance says the opposite of their names', () => {
    const text = file('Date,Description,Debit,Credit,Balance', ...swapped);
    expect(read(text, 'cash').questions).toEqual(['sign']);
    // What is owed on a card goes up with money out.
    expect(read(text, 'credit').questions).toEqual([]);
  });

  it('take the odd sign in a column for a reversal, and ask', () => {
    const rows = ['2026-01-02,A,50.00,', '2026-01-03,B,20.00,', '2026-01-04,A REFUND,-50.00,'];
    const text = file('Date,Description,Debit,Credit', ...rows);
    expect(read(text, 'cash')).toMatchObject({
      ...{ amounts: [-5000, -2000, 5000], questions: ['sign'] },
    });
    const balances = ['950.00', '930.00', '980.00'].map((balance, i) => `${rows[i]},${balance}`);
    expect(read(file('Date,Description,Debit,Credit,Balance', ...balances), 'cash')).toMatchObject({
      amounts: [-5000, -2000, 5000],
      questions: [],
    });
  });
});

describe('a column with the direction', () => {
  const header = 'Date,Description,Type,Amount';

  it('is not forgotten over one amount with a minus', () => {
    const rows = [
      ...['2026-01-02,A,Debit,5.00', '2026-01-03,B,Debit,7.00', '2026-01-04,A,Debit,-5.00'],
      '2026-01-05,C,Credit,90.00',
    ];
    expect(read(file(header, ...rows), 'cash')).toMatchObject({
      ...{ amounts: [-500, -700, 500, 9000], questions: ['sign'] },
    });
  });

  it('confirms the signs it agrees with, whatever words it does not know', () => {
    const rows = [
      ...['2026-01-02,A,Sale,-5.00', '2026-01-03,B,Sale,-7.00', '2026-01-04,C,Return,2.00'],
      ...['2026-01-05,D,Sale,-1.00', '2026-01-06,E,Payment,40.00'],
    ];
    const card = file(header, ...rows);
    expect(read(card, 'credit')).toMatchObject({
      ...{ amounts: [-500, -700, 200, -100, 4000], questions: [] },
    });
    const turned = card.replaceAll(/,(-?)([\d.]+)$/gm, (_, minus, size) =>
      minus ? `,${size}` : `,-${size}`,
    );
    expect(read(turned, 'credit')).toMatchObject({
      ...{ amounts: [-500, -700, 200, -100, 4000], questions: [] },
    });
  });

  it('is read to the end for words it does not know', () => {
    const rows = Array.from({ length: 350 }, (_, i) => `2026-01-02,SHOP ${i},Debit,5.00`);
    const late = file(header, '2026-01-01,PAY,Credit,9.00', ...rows, '2026-01-03,FEE,Charge,9.00');
    const { mapping, questions } = read(late, 'cash');
    expect(questions).toEqual(['sign']);
    expect(mapping.amount).toEqual({
      ...{ kind: 'typed', column: 3, type: 2, out: ['Debit', 'Charge'], in: ['Credit'] },
    });
    // In a later file, a word that nobody placed is not read as anything.
    const text = file(header, '2026-02-01,FEE,Levy,3.00', '2026-02-01,FEE,Debit,3.00');
    const { rows: next } = parseCsv(readTable(text, ','), mapping);
    expect(next.map(({ amount }) => amount)).toEqual([null, -300]);
  });
});

describe('the first row', () => {
  it('is not taken for the names of the columns when it cannot be read', () => {
    const rows = [
      ...['2026-01-02,PAYROLL,tbd,,', '2026-01-03,PAYROLL,50.00,,150.00'],
      '2026-01-04,GROCER,,12.00,138.00',
    ];
    const text = file('Date,Description,Credit,Debit,Balance', ...rows);
    const { mapping, amounts, linesLeftOut } = read(text, 'cash');
    expect(mapping).toMatchObject({ hasHeader: true, skipRows: 0 });
    expect(mapping.amount).toEqual({ kind: 'debitCredit', debit: 3, credit: 2 });
    expect(amounts).toEqual([null, 5000, -1200]);
    expect(linesLeftOut).toBe(0);
    // Without names, and with a date that does not exist.
    expect(read(file(...rows), 'cash').amounts).toEqual([null, 5000, -1200]);
    const noDay = text.replace('2026-01-02', '2026-02-30');
    expect(read(noDay, 'cash')).toMatchObject({
      ...{ mapping: { hasHeader: true, skipRows: 0 }, questions: ['date'] },
    });
  });
});

/**
 * Writes files of which the true amounts are known, in all the ways banks do, and reads them back.
 * It may ask, but may not be wrong without asking.
 */
describe('files in every layout', () => {
  const layouts = [
    ...(['in', 'out'] as const).map((positive) => ({ kind: 'signed' as const, positive })),
    ...(['debit', 'credit'] as const).map((first) => ({ kind: 'columns' as const, first })),
    { kind: 'typed' as const },
  ];
  const cases = layouts.flatMap((layout) =>
    (['cash', 'credit', undefined] as const).flatMap((kind) =>
      [true, false].flatMap((hasHeader) =>
        (['none', 'held', 'owed'] as const).map((balance) => ({
          ...{ layout, kind, hasHeader, balance },
        })),
      ),
    ),
  );
  const money = (cents: number) => (cents / 100).toFixed(2);

  it.each(cases)('$layout, $kind, header $hasHeader, balance $balance', (options) => {
    const { layout, kind, hasHeader, balance } = options;
    // A chequing account does not show what is held as a debt, nor money out without a minus and
    // without a balance that tells.
    if (kind === 'cash' && balance === 'owed') return;
    if (kind === 'cash' && balance === 'none' && 'positive' in layout && layout.positive === 'out')
      return;
    const random = createRandom(JSON.stringify(options));
    let asked = 0;
    const runs = 60;
    for (let run = 0; run < runs; run++) {
      const count = random.int(1, 12);
      const sizes = random.chance(0.2)
        ? [2000]
        : [500, 1250, 2000, 9900, 40_000, random.int(1, 9e4)];
      const truth = Array.from({ length: count }, () =>
        random.chance(0.3) ? random.pick(sizes) : -random.pick(sizes),
      );
      const total = truth.reduce((sum, amount) => sum + amount, 0);
      let held = random.chance(0.4) ? -total : random.int(-50_000, 200_000);
      let day = 1;
      const rows = truth.map((amount) => {
        held += amount;
        day += random.int(0, 2);
        const date = `2026-01-${String(day).padStart(2, '0')}`;
        const size = money(Math.abs(amount));
        const isOut = amount < 0;
        const cells = [date, random.pick(['TINY KETTLE', 'HOLLOW OAK', 'MOSSY PINE'])];
        if (layout.kind === 'signed') {
          cells.push(money(layout.positive === 'in' ? amount : -amount));
        } else if (layout.kind === 'typed') cells.push(isOut ? 'Debit' : 'Credit', size);
        else cells.push(...((layout.first === 'debit') === isOut ? [size, ''] : ['', size]));
        if (balance !== 'none') cells.push(money(balance === 'held' ? held : -held));
        return { amount, cells: cells.join(',') };
      });
      const isNewestFirst = random.chance(0.5);
      if (isNewestFirst) rows.reverse();
      const names = {
        signed: 'Amount',
        columns: 'first' in layout && layout.first === 'debit' ? 'Debit,Credit' : 'Credit,Debit',
        typed: 'Type,Amount',
      }[layout.kind];
      const header = `Date,Description,${names}${balance === 'none' ? '' : ',Balance'}`;
      const text = file(...(hasHeader ? [header] : []), ...rows.map(({ cells }) => cells));

      const { amounts, questions, balances } = read(text, kind);
      if (questions.length > 0) {
        asked++;
        continue;
      }
      expect(amounts, text).toEqual(rows.map(({ amount }) => amount));
      if (balances[0]) expect(balances[0].balance, text).toBe(held);
    }
    // Named columns, and an account with a balance, leave nothing to ask in most files.
    const isPlain = hasHeader && layout.kind !== 'signed' && kind !== undefined;
    if (isPlain) expect(asked).toBe(0);
    if (kind === 'cash' && balance === 'held') expect(asked).toBeLessThan(runs / 3);
  });
});
