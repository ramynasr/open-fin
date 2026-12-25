import { describe, expect, it } from 'vitest';
import {
  type EntryAmount,
  type EntryKind,
  type GoalTerms,
  goalCreate,
  goalFinish,
  goalMonth,
  goalPace,
  goalTotals,
  overdrawn,
  steadyAmount,
} from './goals.ts';
import { newId } from './ids.ts';

const accountId = newId();
const terms = (changes: Partial<GoalTerms> = {}): GoalTerms => ({
  targetAmount: 600_000,
  startDate: '2026-03-04',
  targetDate: '2026-11-15',
  contributionMode: 'auto',
  monthlyAmount: null,
  endedOn: null,
  ...changes,
});
const entry = (
  date: string,
  amount: number,
  kind: EntryKind = 'contribute',
  accountId = 'savings',
): EntryAmount => ({ date, amount, kind, accountId });

/** A bike for 6,000.00 by November, begun in March with 1,200.00: nine months of 533.34. */
const bike = terms();
const opening = entry('2026-03-04', 120_000, 'opening');

describe('what is saved', () => {
  it('keeps what was spent on the goal, and loses what was released', () => {
    const entries = [opening, entry('2026-04-01', 50_000)];
    expect(goalTotals(entries)).toEqual({ saved: 170_000, spent: 0, setAside: 170_000 });
    entries.push(entry('2026-04-20', 30_000, 'withdraw_spent'));
    expect(goalTotals(entries)).toEqual({ saved: 170_000, spent: 30_000, setAside: 140_000 });
    entries.push(entry('2026-04-21', 20_000, 'withdraw_released'));
    expect(goalTotals(entries)).toEqual({ saved: 150_000, spent: 30_000, setAside: 120_000 });
    expect(goalTotals([])).toEqual({ saved: 0, spent: 0, setAside: 0 });
  });

  it('cannot leave an account before it was there', () => {
    const [put, take] = [entry('2026-04-05', 100), entry('2026-04-05', 100, 'withdraw_spent')];
    // On the same day, what goes in comes first.
    expect(overdrawn([take, put])).toBeNull();
    const early = entry('2026-04-04', 100, 'withdraw_released');
    expect(overdrawn([put, early])).toBe(early);
    expect(overdrawn([put, take, entry('2026-04-06', 100)])).toBeNull();
    const elsewhere = entry('2026-04-06', 1, 'withdraw_spent', 'chequing');
    expect(overdrawn([put, elsewhere])).toBe(elsewhere);
  });
});

describe('the amount of a month', () => {
  const due = (goal: GoalTerms, entries: EntryAmount[], month: string, on = '2026-03-10') =>
    goalMonth(goal, entries, month, on).due;

  it('shares out what is missing over the months up to the target date, both ends included', () => {
    expect(steadyAmount(bike, [opening])).toBe(53_334);
    const months = ['02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
    const amounts = months.map((month) => due(bike, [opening], `2026-${month}`));
    // 4,800.00 over nine months does not come out even: the later months are a cent less.
    expect(amounts).toEqual([
      ...[0, 53_334, 53_334, 53_334, 53_333, 53_333, 53_333, 53_333, 53_333, 53_333, 0],
    ]);
    expect(amounts.reduce((sum, amount) => sum + amount)).toBe(480_000);
  });

  it('stays the same while the owner contributes, and makes up for it from the next month on', () => {
    const [half, more] = [entry('2026-03-20', 20_000), entry('2026-03-21', 100_000)];
    expect(due(bike, [opening, half], '2026-03')).toBe(53_334);
    // Seen in March, the rest is still to come. Seen in April, it did not come.
    expect(due(bike, [opening, half], '2026-04')).toBe(53_334);
    expect(due(bike, [opening, half], '2026-04', '2026-04-01')).toBe(57_500);
    // 4,800.00 - 1,200.00 over eight months.
    expect(due(bike, [opening, half, more], '2026-04')).toBe(45_000);
  });

  it('is the owner’s own amount until the last bit, whatever the target date', () => {
    const goal = terms({ contributionMode: 'manual', monthlyAmount: 200_000 });
    const months = ['2026-03', '2026-04', '2026-05', '2026-06', '2027-01'];
    expect(months.map((month) => due(goal, [opening], month))).toEqual([
      ...[200_000, 200_000, 80_000, 0, 0],
    ]);
    const open = { ...goal, targetDate: null };
    expect(months.map((month) => due(open, [], month))).toEqual([200_000, 200_000, 200_000, 0, 0]);
  });

  it('is the amount it began with once the target date has passed', () => {
    const entries = [opening, entry('2026-10-05', 400_000)];
    // The whole rest while there is still time, 800.00, and then no more than 533.34 a month.
    expect(due(bike, entries, '2026-11', '2026-11-30')).toBe(80_000);
    expect(due(bike, entries, '2026-12', '2026-12-01')).toBe(53_334);
    expect(due(bike, entries, '2027-01', '2026-12-01')).toBe(26_666);
    expect(due(bike, entries, '2027-02', '2026-12-01')).toBe(0);
  });

  it('is nothing before the goal starts, when it is over-funded, and once it has ended', () => {
    expect(due(bike, [], '2026-02')).toBe(0);
    expect(due(bike, [entry('2026-03-05', 700_000)], '2026-04')).toBe(0);
    const ended = terms({ endedOn: '2026-05-20' });
    expect(['05', '06'].map((month) => due(ended, [], `2026-${month}`, '2026-05-25'))).toEqual([
      ...[0, 0],
    ]);
  });

  it('is the same for later months when money is spent on the goal, and more when it is taken back', () => {
    const paid = [opening, entry('2026-03-05', 53_334)];
    const seen = (...entries: EntryAmount[]) =>
      ['2026-04', '2026-05', '2026-11'].map((month) => due(bike, [...paid, ...entries], month));
    expect(seen()).toEqual([53_334, 53_334, 53_333]);
    expect(seen(entry('2026-03-06', 100_000, 'withdraw_spent'))).toEqual(seen());
    // 800.00 over the eight months that are left.
    expect(seen(entry('2026-03-06', 80_000, 'withdraw_released'))).toEqual([
      ...[63_334, 63_334, 63_333],
    ]);
  });

  it('is for next month what it will be then, also when money went out and in again', () => {
    const all: EntryAmount[][] = [
      [entry('2026-03-05', 53_334)],
      [entry('2026-03-05', 53_334), entry('2026-03-06', 100_000, 'withdraw_released')],
      [entry('2026-03-05', 70_000), entry('2026-03-06', 20_000, 'withdraw_released')],
      [entry('2026-03-05', 53_334), entry('2026-03-06', 53_334, 'withdraw_released')],
    ];
    for (const entries of all) {
      const now = due(bike, [opening, ...entries], '2026-04');
      expect(now).toBe(due(bike, [opening, ...entries], '2026-04', '2026-04-01'));
    }
  });
});

describe('what the plan counts in a month', () => {
  const goal = terms({ contributionMode: 'manual', monthlyAmount: 20_000, targetDate: null });
  const counted = (...entries: EntryAmount[]) =>
    goalMonth(goal, entries, '2026-04', '2026-04-10').counted;
  const early = entry('2026-03-05', 100_000);

  it('is the amount due before anything is contributed, and more when more goes in', () => {
    expect(counted(early)).toBe(20_000);
    expect(counted(early, entry('2026-04-02', 5_000))).toBe(20_000);
    expect(counted(early, entry('2026-04-02', 50_000))).toBe(50_000);
  });

  it('is less by what was released, but not by what was spent on the goal', () => {
    const released = (amount: number) => entry('2026-04-03', amount, 'withdraw_released');
    expect(counted(early, released(5_000))).toBe(15_000);
    // More than this month put in: the rest was saved in other months, and gives this one nothing.
    expect(counted(early, released(35_000))).toBe(0);
    expect(counted(early, entry('2026-04-02', 50_000), released(30_000))).toBe(20_000);
    expect(counted(early, entry('2026-04-03', 35_000, 'withdraw_spent'))).toBe(20_000);
  });

  it('leaves out what was there when the goal was made', () => {
    expect(goalMonth(bike, [opening], '2026-03', '2026-03-10')).toEqual({
      ...{ due: 53_334, contributed: 0, released: 0, counted: 53_334 },
    });
  });

  it('is what really went in for a month that is over, whatever changes later', () => {
    const entries = [
      ...[opening, entry('2026-03-05', 60_000), entry('2026-05-06', 50_000)],
      ...[entry('2026-05-20', 35_000, 'withdraw_released'), entry('2026-06-02', 9_000)],
      ...[entry('2026-06-03', 20_000, 'withdraw_released')],
    ];
    const months = ['2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
    const past = (goal: GoalTerms) =>
      months.map((month) => goalMonth(goal, entries, month, '2026-07-10'));
    // Nothing went in during April, and in June more was taken back than went in.
    expect(past(bike).map((month) => month.counted)).toEqual([0, 60_000, 0, 15_000, 0]);
    expect(past(bike)[2]).toEqual({ due: 0, contributed: 0, released: 0, counted: 0 });
    const edits: Partial<GoalTerms>[] = [
      { targetAmount: 1_200_000 },
      { targetAmount: 1 },
      { targetDate: '2028-01-01' },
      { targetDate: '2026-07-01' },
      { startDate: '2025-01-01' },
      { contributionMode: 'manual', monthlyAmount: 45_000 },
      { contributionMode: 'manual', monthlyAmount: 1, targetDate: null },
      { endedOn: '2026-05-10' },
      { endedOn: '2026-07-09' },
    ];
    for (const edit of edits) expect(past(terms(edit)), JSON.stringify(edit)).toEqual(past(bike));
  });

  it('is what really went in for a month in which the goal ended', () => {
    const ended = { ...goal, endedOn: '2026-04-20' };
    const month = (...entries: EntryAmount[]) =>
      goalMonth(ended, entries, '2026-04', '2026-06-01').counted;
    expect(month(early)).toBe(0);
    expect(month(early, entry('2026-04-02', 5_000))).toBe(5_000);
  });
});

describe('how it stands against its target date', () => {
  const pace = (on: string, entries: EntryAmount[], goal = bike) => {
    const found = goalPace(goal, entries, on);
    return found && `${found.state} ${found.months}`;
  };
  const march = entry('2026-03-31', 53_334);

  it('is on track while each month has its amount, and the current one still can', () => {
    expect(pace('2026-03-10', [opening])).toBe('on-track 0');
    expect(pace('2026-03-31', [opening, march])).toBe('on-track 0');
    expect(pace('2026-04-30', [opening, march])).toBe('on-track 0');
    // The last month too, up to the target date.
    const all = entry('2026-10-31', 53_334 * 7);
    expect(pace('2026-11-15', [opening, march, all])).toBe('on-track 0');
  });

  it('is behind by the months it would finish late', () => {
    expect(pace('2026-04-01', [opening])).toBe('behind 1');
    expect(pace('2026-06-01', [opening])).toBe('behind 3');
    // Half of March is missing, which takes one month more.
    expect(pace('2026-04-01', [opening, entry('2026-03-31', 26_000)])).toBe('behind 1');
  });

  it('stays behind after a missed month until the end, though what is due gets there in time', () => {
    const entries = [opening];
    const seen: unknown[] = [];
    for (const month of ['04', '05', '06', '07', '08', '09', '10', '11']) {
      const on = `2026-${month}-10`;
      expect(goalFinish(bike, entries, on)).toBe('2026-11');
      const { due } = goalMonth(bike, entries, `2026-${month}`, on);
      entries.push(entry(on, due));
      seen.push(pace(on, entries));
    }
    expect(seen).toEqual([...Array(7).fill('behind 1'), 'reached 0']);
  });

  it('goes by the terms as they are now, when they change halfway', () => {
    const paid = [3, 4, 5, 6].map((month) => entry(`2026-0${month}-20`, 53_334));
    const on = '2026-07-01';
    const see = (changes: Partial<GoalTerms>) => {
      const goal = terms(changes);
      const { due } = goalMonth(goal, [opening, ...paid], '2026-07', on);
      return [pace(on, [opening, ...paid], goal), due];
    };
    // 2,666.64 is left, over the five months to November.
    expect(see({})).toEqual(['on-track 0', 53_333]);
    // Twice the target asks 1,200.00 a month from the start, and 1,733.33 from now on.
    expect(see({ targetAmount: 1_200_000 })).toEqual(['behind 3', 173_333]);
    expect(see({ targetDate: '2027-03-01' })).toEqual(['ahead 1', 29_630]);
    expect(see({ targetDate: '2026-08-31' })).toEqual(['behind 2', 133_332]);
    // Completed and open again, it goes on where it was.
    expect(see({ endedOn: '2026-06-30' })).toEqual([null, 0]);
    expect(see({ endedOn: null })).toEqual(see({}));
  });

  it('is ahead by the months it would finish early', () => {
    const extra = entry('2026-04-02', 153_334);
    expect(pace('2026-04-02', [opening, march, extra])).toBe('ahead 1');
    // 3,666.66 is left, which still takes the seven months to November.
    expect(pace('2026-04-02', [opening, march, entry('2026-04-02', 60_000)])).toBe('on-track 0');
  });

  it('falls back when money is released, and not when it is spent on the goal', () => {
    const saved = [opening, march];
    const take = (kind: EntryKind) => entry('2026-04-01', 100_000, kind);
    expect(pace('2026-04-01', [...saved, take('withdraw_spent')])).toBe('on-track 0');
    expect(pace('2026-04-01', [...saved, take('withdraw_released')])).toBe('behind 2');
  });

  it('is behind once the date has passed, by one month at least', () => {
    const most = [opening, entry('2026-10-01', 479_000)];
    expect(pace('2026-11-15', most)).toBe('on-track 0');
    expect(pace('2026-11-16', most)).toBe('behind 1');
    expect(pace('2027-02-01', most)).toBe('behind 3');
    expect(pace('2026-12-01', [opening])).toBe('behind 9');
  });

  it('is reached with the target or more, also after the date', () => {
    expect(pace('2027-02-01', [opening, entry('2026-05-01', 480_000)])).toBe('reached 0');
    expect(pace('2026-05-01', [opening, entry('2026-05-01', 900_000)])).toBe('reached 0');
    // Spending it does not undo that. Releasing does.
    const full = [opening, entry('2026-05-01', 480_000)];
    expect(pace('2026-05-02', [...full, entry('2026-05-02', 600_000, 'withdraw_spent')])).toBe(
      'reached 0',
    );
    expect(pace('2026-05-02', [...full, entry('2026-05-02', 1, 'withdraw_released')])).toBe(
      // May has had its amount, so the last cent is for June.
      'ahead 5',
    );
  });

  it('goes by the owner’s own amount, when that is what they chose', () => {
    const goal = (monthlyAmount: number) => terms({ contributionMode: 'manual', monthlyAmount });
    expect(pace('2026-03-10', [opening], goal(53_334))).toBe('on-track 0');
    expect(pace('2026-03-10', [opening], goal(40_000))).toBe('behind 3');
    expect(pace('2026-03-10', [opening], goal(120_000))).toBe('ahead 5');
  });

  it('says nothing without a target date, or once the goal has ended', () => {
    const open = terms({ targetDate: null, contributionMode: 'manual', monthlyAmount: 1000 });
    expect(pace('2030-01-01', [opening], open)).toBeNull();
    expect(pace('2030-01-01', [opening], terms({ endedOn: '2026-05-01' }))).toBeNull();
    const full = [entry('2026-03-05', 600_000)];
    expect(pace('2026-03-05', full, open)).toBe('reached 0');
  });

  it('has an answer for a goal that had it all at the start, and released some', () => {
    const all = entry('2026-03-04', 600_000, 'opening');
    const some = [all, entry('2026-03-05', 1000, 'withdraw_released')];
    expect(steadyAmount(bike, some)).toBe(0);
    expect(pace('2026-03-06', some)).toBe('ahead 8');
    expect(goalFinish(bike, some, '2026-12-06')).toBe('2026-12');
  });
});

describe('when the target is reached', () => {
  const open = terms({ targetDate: null, contributionMode: 'manual', monthlyAmount: 100_000 });

  it('moves forward with more, and back when a month is left out', () => {
    // 4,800.00 at 1,000.00 a month: March to July.
    expect(goalFinish(open, [opening], '2026-03-10')).toBe('2026-07');
    expect(goalFinish(open, [opening, entry('2026-03-11', 280_000)], '2026-03-12')).toBe('2026-05');
    expect(goalFinish(open, [opening], '2026-05-01')).toBe('2026-09');
  });

  it('is the target date for an amount worked out from it, until that has passed', () => {
    expect(goalFinish(bike, [opening], '2026-06-01')).toBe('2026-11');
    expect(goalFinish(bike, [opening, entry('2026-04-01', 400_000)], '2026-12-01')).toBe('2027-01');
  });

  it('is not said once it is reached or ended, and stops at a hundred years', () => {
    expect(goalFinish(open, [entry('2026-03-05', 600_000)], '2026-03-10')).toBeNull();
    expect(goalFinish({ ...open, endedOn: '2026-03-09' }, [], '2026-03-10')).toBeNull();
    expect(goalFinish({ ...open, monthlyAmount: 1 }, [], '2026-03-10')).toBe('2126-03');
  });
});

describe('a new goal', () => {
  const values = {
    ...{ name: 'Bike', targetAmount: 600_000, startDate: '2026-03-04', targetDate: '2026-11-15' },
    ...{ accountId, contributionMode: 'auto', monthlyAmount: null },
    ...{ includeInPlan: true, notes: '' },
  };
  const problems = (changes: object) =>
    goalCreate.safeParse({ ...values, ...changes }).error?.issues.map(({ path }) => path.join('.'));

  it('needs a date to work its amount out from, or an amount', () => {
    expect(goalCreate.parse(values)).toMatchObject({ notes: null, opening: [] });
    expect(problems({ targetDate: null })).toEqual(['targetDate']);
    expect(problems({ contributionMode: 'manual' })).toEqual(['monthlyAmount']);
    const manual = { contributionMode: 'manual', monthlyAmount: 1 };
    expect(problems({ ...manual, targetDate: null })).toBeUndefined();
  });

  it('refuses amounts of nothing, a date before the start and an account named twice', () => {
    expect(problems({ targetAmount: 0 })).toEqual(['targetAmount']);
    expect(problems({ targetDate: '2026-03-03' })).toEqual(['targetDate']);
    expect(problems({ startDate: '0202-03-04' })).toEqual(['startDate']);
    const row = { accountId, amount: 5 };
    expect(problems({ opening: [row, row] })).toEqual(['opening']);
    expect(problems({ opening: [{ ...row, amount: -5 }] })).toEqual(['opening.0.amount']);
  });
});
