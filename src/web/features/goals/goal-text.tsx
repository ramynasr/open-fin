import { addPeriods, periodOf } from '@/shared/dates';
import type { EntryKind, Goal, LinkedTransaction, Pace } from '@/shared/goals';
import { monthlyShare, mostMonths } from '@/shared/goals';
import type { Currency } from '@/shared/money';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { formatDate, formatMonth } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';

export const kindTexts: Record<EntryKind, string> = {
  opening: 'Already saved',
  contribute: 'Set aside',
  withdraw_spent: 'Spent on the goal',
  withdraw_released: 'Taken back',
};

/** What keeps the amount of a linked transaction from saying anything about the goal, if anything. */
export function linkState({ deleted, currency }: LinkedTransaction, goalCurrency: Currency) {
  if (deleted) return 'deleted';
  return currency === goalCurrency ? null : `in ${currency}`;
}

const months = (count: number) => (count === 1 ? '1 month' : `${count} months`);

function paceText({ state, months: count }: Pace): string {
  switch (state) {
    case 'reached':
      return 'Target reached';
    case 'on-track':
      return 'On track';
    default:
      return `${months(count)} ${state}`;
  }
}

/** Whether the goal is completed, or else how it stands against its target date. */
export function GoalBadge({ goal: { status, pace } }: { goal: Goal }) {
  if (status !== 'active') {
    return <Badge variant="secondary">{status === 'completed' ? 'Completed' : 'Archived'}</Badge>;
  }
  if (!pace) return null;
  const variant = pace.state === 'behind' ? 'destructive' : 'outline';
  return <Badge variant={variant}>{paceText(pace)}</Badge>;
}

/**
 * What to put in, and when that gets there. An amount worked out from the target date makes up for the
 * past, so next to "behind" or "ahead" it has to say that it is about the months from now on.
 */
export function Outlook({ goal }: { goal: Goal }) {
  const { currency, contributionMode, monthlyAmount, targetDate, finish, endedOn, status } = goal;
  const { pace } = goal;
  const thisMonth = periodOf(useToday(), 'month');
  if (endedOn) {
    return `${status === 'completed' ? 'Completed' : 'Ended'} on ${formatDate(endedOn)}.`;
  }
  if (!finish) return 'Everything it needs is saved.';
  const isFar = finish >= addPeriods(thisMonth, mostMonths);
  const isInTime = contributionMode === 'auto' && targetDate?.startsWith(finish);
  // What is due this month does not make up for what was taken back in it; the months after it do.
  const evenAmount = isInTime
    ? monthlyShare(goal.left + goal.thisMonth.contributed, thisMonth, finish)
    : goal.thisMonth.due;
  const amount = contributionMode === 'manual' ? monthlyAmount : evenAmount;
  const getsThere =
    isInTime && pace?.state === 'behind'
      ? 'from now on still gets there in'
      : isInTime && pace?.state === 'ahead'
        ? 'from now on is enough for'
        : 'gets there in';
  return (
    <>
      <Money amount={amount ?? 0} currency={currency} className="text-foreground" /> a month
      {isFar
        ? ' takes more than 100 years.'
        : ` ${getsThere} ${formatMonth(finish)}${targetDate ? `. Wanted by ${formatDate(targetDate)}.` : '.'}`}
    </>
  );
}
