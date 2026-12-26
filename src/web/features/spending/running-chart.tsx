import { addDays, daysInRange, periodRange } from '@/shared/dates';
import { formatMoney } from '@/shared/money';
import type { SpendingSection } from '@/shared/spending';
import { LineSeries } from '@/web/components/charts/charts';
import { hiddenAmount, useAmountsHidden } from '@/web/components/money';

interface RunningChartProps {
  label: string;
  section: Pick<SpendingSection, 'currency' | 'running'>;
  /** The key of the period. */
  period: string;
  /** The name of the period, and of what it is compared with. */
  names: { current: string; compared: string };
  /** Opens what was spent up to and including a day. */
  onSelect: (day: string) => void;
}

/** The days of a year are too many to go through one by one, on screen or with the keyboard. */
const dailyUpTo = 100;
const dayText = new Intl.DateTimeFormat('en-CA', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** How the total of a period grew, beside the one it is compared with. */
export function RunningChart({ label, section, period, names, onSelect }: RunningChartProps) {
  const isHidden = useAmountsHidden();
  const { currency, running } = section;
  const { from, to } = periodRange(period);
  const ownDays = daysInRange({ from, to });
  const today = running.current.findLastIndex((amount) => amount !== null);
  // Weeks end on the day reached, so that one of them has the total. The other line ends on the last day.
  const isShown = (day: number) =>
    running.current.length <= dailyUpTo ||
    (day - today) % 7 === 0 ||
    day === running.current.length - 1;
  const shown = running.current.flatMap((_, day) => (isShown(day) ? [day] : []));
  const pick = (amounts: readonly (number | null)[]) => shown.map((day) => amounts[day] ?? null);
  const format = (cents: boolean) => (amount: number) =>
    isHidden ? hiddenAmount : formatMoney(amount, currency, { cents });
  const isOpen = (day: string) => {
    const index = shown.findIndex((other) => addDays(from, other) === day);
    // Before the first day with spending there is nothing to open.
    return Boolean(pick(running.current)[index]);
  };
  return (
    <LineSeries
      label={label}
      periods={shown.map((index) => {
        const day = addDays(from, index);
        // The other period can be longer, and those days are not in this one.
        const isOwn = index < ownDays;
        return { key: day, label: isOwn ? dayText.format(new Date(day)) : `Day ${index + 1}` };
      })}
      lines={[
        { key: 'current', label: names.current, color: 'blue', values: pick(running.current) },
      ]}
      comparison={
        running.compared
          ? { key: 'compared', label: names.compared, values: pick(running.compared) }
          : undefined
      }
      isZeroEmpty
      formatValue={format(true)}
      formatTick={format(false)}
      onSelect={({ key }) => isOpen(key) && onSelect(key)}
      canSelect={({ key }, line) => line.key === 'current' && isOpen(key)}
      className="h-48"
    />
  );
}
