import { periodOf } from '../../../shared/dates.ts';
import { trackerState } from '../../../shared/trackers.ts';
import { defineKind } from '../../lib/notices.ts';
import { listSpent } from './service.ts';

/** The kind of notice about trackers. It is registered in routes.ts. */
export const trackerTarget = defineKind({
  id: 'tracker_target',
  name: 'Tracker near or over its target',
  summary:
    'The spending of a tracker gets near its monthly target, or goes over it. You hear each of the two once a month.',
  tells: 'change',
  fields: {
    percent: {
      type: 'number',
      label: 'Near from',
      unit: '% of the target',
      min: 1,
      max: 100,
      default: 80,
    },
  },
  look({ db, today, settings }) {
    // The figures are those of the tracker's own page.
    const month = periodOf(today, 'month');
    const found = listSpent(db, today).map(({ id, name, currency, target, spent }) => {
      // Only what is spent counts here. Where the month is heading changes from day to day.
      const state = trackerState({
        ...{ spent, projected: spent, target },
        nearPercent: settings.percent,
      });
      const shared = {
        ...{ period: month, oncePer: month, link: `/trackers/${id}` },
        text: [
          { amount: spent, currency },
          ' spent this month up to ',
          { date: today },
          ', of a target of ',
          { amount: target, currency },
        ],
      };
      const over = {
        ...{ ...shared, subject: `${id}:over`, title: `Over target: ${name}` },
        holds: state === 'over',
      };
      const near = {
        ...{ ...shared, subject: `${id}:near`, title: `Near target: ${name}` },
        holds: state !== 'under',
        // A large bill can pass both at once. Then only the larger news is told.
        isQuiet: state === 'over',
      };
      return { over, near };
    });
    return [...found.map(({ over }) => over), ...found.map(({ near }) => near)];
  },
  sumUp: (rest) => [
    {
      title: `Trackers near or over their target: ${rest.length.toLocaleString('en-CA')} more`,
      text: [],
      link: '/trackers',
    },
  ],
});
