import { periodOf } from '../../../shared/dates.ts';
import { currencies } from '../../../shared/money.ts';
import { defineKind } from '../../lib/notices.ts';
import { readPlan } from './read.ts';

/** The kind of notice about the plan. It is registered in routes.ts. */
export const planLow = defineKind({
  id: 'plan_low',
  name: 'Plan running low',
  summary:
    'Little of the income of the month is left in your plan, or more goes out than comes in. You hear each of the two once a month.',
  tells: 'change',
  fields: {
    percent: {
      type: 'number',
      label: 'Low from',
      unit: '% of the income left',
      min: 1,
      max: 100,
      default: 10,
    },
  },
  look({ db, today, settings }) {
    // The figures are those of the page.
    const month = periodOf(today, 'month');
    const { currencies: plans, range } = readPlan(db, month, today);
    // Every currency each time, so that the first news of one is not its first look as well.
    const found = currencies.map((currency) => {
      const plan = plans.find((each) => each.currency === currency);
      const income = plan?.income.total ?? 0;
      const available = plan?.available ?? 0;
      // Without income to plan with, the first thing that is bought would be too much already.
      const isOver = income > 0 && available < 0;
      const isLow = income > 0 && available * 100 <= income * settings.percent;
      const where = plans.length > 1 ? ` in ${currency}` : '';
      const shared = {
        ...{ period: month, oncePer: month, link: `/plan?month=${month}&currency=${currency}` },
      };
      const over = {
        ...{ ...shared, subject: `${currency}:over`, title: `Plan over your income${where}` },
        holds: isOver,
        text: [
          { amount: 0 - available, currency },
          ' more goes out than comes in this month, with an income of ',
          { amount: income, currency },
        ],
      };
      const low = {
        ...{ ...shared, subject: `${currency}:low`, title: `Plan running low${where}` },
        holds: isLow,
        // A large bill can pass both at once. Then only the larger news is told.
        isQuiet: isOver,
        text: [
          { amount: available, currency },
          ' left up to ',
          { date: range.to },
          ', of an income of ',
          { amount: income, currency },
        ],
      };
      return { over, low };
    });
    return [...found.map(({ over }) => over), ...found.map(({ low }) => low)];
  },
});
