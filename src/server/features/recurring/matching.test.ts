import { describe, expect, it } from 'vitest';
import { addDays, daysInRange } from '../../../shared/dates.ts';
import { amountFits, type MatchMode, matchModes } from '../../../shared/recurring.ts';
import { type Match, matchPayments, type OpenOccurrence, type Payment } from './matching.ts';

const payment = (id: string, date: string, amount: number, more: Partial<Payment> = {}) => ({
  ...{ id, date, amount, accountId: 'chequing', payeeId: 'landlord' },
  ...more,
});
const due = (
  id: string,
  dueDate: string,
  expected: number,
  more: Partial<OpenOccurrence> = {},
): OpenOccurrence => ({
  ...{ id, dueDate, expected, seriesId: 'rent', accountId: 'chequing', payeeId: 'landlord' },
  ...{ matchMode: 'auto', reach: 10 },
  ...more,
});
const pairs = (matches: Match[]) =>
  Object.fromEntries(matches.map((match) => [match.transactionId, match.occurrenceId]));

describe('amounts', () => {
  const fits = (mode: MatchMode, expected: number, ...amounts: number[]) =>
    amounts.map((amount) => amountFits(mode, expected, amount));

  it('compares to the cent, with 15% either way, or by the rule of the app', () => {
    expect(fits('exact', -6000, -6000, -6001, -5999)).toEqual([true, false, false]);
    expect(fits('range', -6000, -5100, -6900, -5099, -6901)).toEqual([true, true, false, false]);
    // 15% of 0.99 is 14.85 cents.
    expect(fits('range', -99, -113, -85, -114, -84)).toEqual([true, true, false, false]);
    expect(fits('auto', 10_000, 7500, 12_500, 7499, 12_501)).toEqual([true, true, false, false]);
    expect(fits('auto', -399, -599, -199, -600, -198)).toEqual([true, true, false, false]);
    expect(fits('any', -6000, -1, -999_999)).toEqual([true, true]);
  });

  it('never takes money the other way, whatever the mode', () => {
    for (const mode of matchModes) {
      expect(fits(mode, -100, 100, 0)).toEqual([false, false]);
      expect(fits(mode, 100, -100, 0)).toEqual([false, false]);
    }
  });
});

describe('matching', () => {
  it('needs the same payee and account, within 10 days before or after', () => {
    const rent = [due('march', '2026-03-15', -1000)];
    const found = (more: Partial<Payment>) =>
      matchPayments([payment('t', '2026-03-15', -1000, more)], rent).length;
    expect(found({})).toBe(1);
    expect(found({ date: '2026-03-05' })).toBe(1);
    expect(found({ date: '2026-03-25' })).toBe(1);
    expect(found({ date: '2026-03-04' })).toBe(0);
    expect(found({ date: '2026-03-26' })).toBe(0);
    expect(found({ payeeId: 'grocer' })).toBe(0);
    expect(found({ accountId: 'card' })).toBe(0);
    const nobody = [due('march', '2026-03-15', -1000, { payeeId: null })];
    expect(matchPayments([payment('t', '2026-03-15', -1000, { payeeId: null })], nobody)).toEqual(
      [],
    );
  });

  it('prefers the closest date, then the closest amount, then the oldest occurrence', () => {
    const occurrences = [
      due('late', '2026-03-20', -1000),
      due('early', '2026-03-10', -1000),
      due('dear', '2026-03-10', -1100),
    ];
    const one = (date: string, amount: number) =>
      matchPayments([payment('t', date, amount)], occurrences)[0]?.occurrenceId;
    expect(one('2026-03-16', -1100)).toBe('late');
    expect(one('2026-03-12', -1090)).toBe('dear');
    expect(one('2026-03-12', -1010)).toBe('early');
    expect(one('2026-03-15', -1000)).toBe('early');
  });

  it('uses every payment and every occurrence once, so the next best takes what is left', () => {
    const occurrences = [due('one', '2026-03-01', -1000), due('eight', '2026-03-08', -1000)];
    const payments = [
      payment('first', '2026-03-05', -1000),
      payment('second', '2026-03-08', -1000),
      payment('third', '2026-03-09', -1000),
    ];
    // The one on the 5th is closer to the 8th, which the one on that very day already pays.
    expect(pairs(matchPayments(payments, occurrences))).toEqual({ second: 'eight', first: 'one' });
  });

  it('does not match what the owner took away, with anything of that series', () => {
    const occurrences = [
      due('one', '2026-03-01', -1000),
      due('eight', '2026-03-08', -1000),
      due('other', '2026-03-10', -1000, { seriesId: 'parking' }),
    ];
    const isRent = (id: string, seriesId: string) => id === 't' && seriesId === 'rent';
    expect(pairs(matchPayments([payment('t', '2026-03-02', -1000)], occurrences, isRent))).toEqual({
      t: 'other',
    });
  });

  it('takes the older of two that are equally near, whatever order they come in', () => {
    const rent = [due('march', '2026-03-15', -1000)];
    const payments = [payment('1', '2026-03-15', -1050), payment('2', '2026-03-15', -950)];
    expect(pairs(matchPayments(payments, rent))).toEqual({ 1: 'march' });
    expect(pairs(matchPayments(payments.toReversed(), rent))).toEqual({ 1: 'march' });
    const two = [due('b', '2026-03-15', -1000), due('a', '2026-03-15', -1000)];
    expect(pairs(matchPayments([payment('1', '2026-03-15', -1000)], two))).toEqual({ 1: 'a' });
  });

  it('gives the same, valid pairs in whatever order the rows come', () => {
    let state = 11;
    const random = (below: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
      // The high bits: the low ones of such a generator repeat after a few steps.
      return Math.floor((state / 0x80000000) * below);
    };
    const shuffled = <T>(items: T[]) =>
      items
        .map((item) => ({ item, at: random(1_000_000) }))
        .sort((a, b) => a.at - b.at)
        .map(({ item }) => item);
    for (let time = 0; time < 200; time++) {
      const payees = ['landlord', 'grocer'];
      const payments = Array.from({ length: 12 }, (_, i) =>
        payment(`t${i}`, addDays('2026-03-01', random(40)), -900 - 50 * random(5), {
          payeeId: payees[random(2)] ?? null,
        }),
      );
      const occurrences = Array.from({ length: 8 }, (_, i) =>
        due(`o${i}`, addDays('2026-03-01', random(40)), -1000, {
          payeeId: payees[random(2)] ?? null,
          matchMode: matchModes[random(4)] ?? 'any',
        }),
      );
      const matches = matchPayments(payments, occurrences);
      expect(pairs(matchPayments(shuffled(payments), shuffled(occurrences)))).toEqual(
        pairs(matches),
      );
      expect(new Set(matches.map((match) => match.occurrenceId)).size).toBe(matches.length);

      const could = (t: Payment, o: OpenOccurrence) => {
        const [from, to] = [t.date, o.dueDate].toSorted() as [string, string];
        const isNear = daysInRange({ from, to }) - 1 <= 10;
        return isNear && t.payeeId === o.payeeId && amountFits(o.matchMode, o.expected, t.amount);
      };
      const paid = new Map(matches.map((match) => [match.occurrenceId, match.transactionId]));
      const used = new Set(paid.values());
      for (const o of occurrences) {
        const by = payments.find(({ id }) => id === paid.get(o.id));
        if (by) expect(could(by, o)).toBe(true);
        // Nothing that fits is left over on both sides.
        else expect(payments.filter((t) => !used.has(t.id) && could(t, o))).toEqual([]);
      }
    }
  });
});
