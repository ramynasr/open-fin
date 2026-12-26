import { spanRange, spans } from '../../../../shared/calendar.ts';
import { addDays } from '../../../../shared/dates.ts';
import { defineKind, settingsOf } from '../../../lib/notices.ts';
import { projectAccounts } from '../../calendar/projection.ts';
import { lowBalance, watchedAccounts } from './low-balance.ts';

export const projectedLowBalance = defineKind({
  id: 'projected_low_balance',
  name: 'Low balance ahead',
  summary:
    'What is still to come will take an account below its amount in “Low balance”. You hear it again only after it was not to be expected any more.',
  tells: 'change',
  fields: {
    days: {
      type: 'number',
      label: 'This long ahead',
      unit: 'days',
      unitOfOne: 'day',
      min: 1,
      max: 60,
      default: 14,
    },
  },
  goesBy: lowBalance.id,
  look({ db, today, settings }) {
    const { amounts, accountIds } = settingsOf(db, lowBalance);
    const watched = new Map(
      watchedAccounts(db, accountIds, today).map((account) => [account.id, account]),
    );
    if (watched.size === 0) return [];
    const range = { from: today, to: addDays(today, settings.days) };
    const floors = new Map([...watched].map(([id, { currency }]) => [id, amounts[currency]]));
    const { currencies } = projectAccounts(
      db,
      { account: [...floors.keys()], range, floors },
      today,
    );
    // The calendar opens for the shortest time that has all of these days.
    const span = spans.find((each) => spanRange(each, today).to >= range.to) ?? '12m';
    return currencies
      .flatMap(({ currency, accounts }) =>
        accounts.map(({ id, opening, lowest, shortfall }) => {
          const limit = amounts[currency];
          const from = shortfall?.date ?? lowest.date;
          return {
            subject: id,
            // One that is low today is told as that.
            holds: shortfall !== null && opening >= limit,
            title: `Low balance ahead: ${watched.get(id)?.name}`,
            text: [
              { amount: lowest.balance, currency },
              ' expected on ',
              { date: lowest.date },
              ...(from === lowest.date
                ? [', which is below ', { amount: limit, currency }]
                : [', and below ', { amount: limit, currency }, ' from ', { date: from }]),
            ],
            link: `/calendar?account=${id}&span=${span}`,
            from,
          };
        }),
      )
      .toSorted((a, b) => a.from.localeCompare(b.from));
  },
});
