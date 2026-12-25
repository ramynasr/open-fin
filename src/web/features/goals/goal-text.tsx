import { addPeriods, periodOf, today } from '@/shared/dates';
import type { EntryKind, Goal, Pace } from '@/shared/goals';
import { mostMonths } from '@/shared/goals';
import { Money } from '@/web/components/money';
import { Badge } from '@/web/components/ui/badge';
import { formatDate, formatMonth } from '@/web/lib/date-text';

export const kindTexts: Record<EntryKind, string> = {
  opening: 'Already saved',
  contribute: 'Set aside',
  withdraw_spent: 'Spent on the goal',
  withdraw_released: 'Taken back',
};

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

/** What to put in, and when that gets there. */
export function Outlook({ goal }: { goal: Goal }) {
  const { currency, contributionMode, monthlyAmount, targetDate, finish, endedOn, status } = goal;
  if (endedOn) {
    return `${status === 'completed' ? 'Completed' : 'Ended'} on ${formatDate(endedOn)}.`;
  }
  if (!finish) return 'Everything it needs is saved.';
  const thisMonth = periodOf(today(), 'month');
  const isFar = finish >= addPeriods(thisMonth, mostMonths);
  const amount = contributionMode === 'manual' ? monthlyAmount : goal.thisMonth.due;
  return (
    <>
      <Money amount={amount ?? 0} currency={currency} className="text-foreground" /> a month
      {isFar
        ? ' takes more than 100 years.'
        : ` gets there in ${formatMonth(finish)}${targetDate ? `. Wanted by ${formatDate(targetDate)}.` : '.'}`}
    </>
  );
}
