import { EyeOff } from 'lucide-react';
import type { Figure } from '@/shared/reports';

const linesOf = (count: number) => (count === 1 ? '1 line' : `${count.toLocaleString()} lines`);

/** The lines in a figure that reports normally leave out, those of refunds shown apart included. */
export const leftOutIn = ({ leftOut = 0, leftOutRefunds = 0 }: Figure) => leftOut + leftOutRefunds;

/** The same in a group and in what it is compared with. */
export const leftOutInBoth = (figure: Figure & { other?: Figure }) =>
  leftOutIn(figure) + (figure.other ? leftOutIn(figure.other) : 0);

/** Marks a group with lines in it that reports normally leave out. */
export function LeftOutMark({ count = 0 }: { count?: number }) {
  if (count === 0) return null;
  const text = `Has ${linesOf(count)} normally left out`;
  return (
    <span title={text} className="ml-1.5 inline-flex shrink-0 align-middle text-muted-foreground">
      <EyeOff aria-hidden className="size-3.5" />
      <span className="sr-only">{text}</span>
    </span>
  );
}

/** Says above a report, on screen and on paper, that it counts more than others do. */
export function LeftOutNotice({
  report,
}: {
  report: { currencies: readonly { total: Figure; other?: Figure }[] };
}) {
  const count = report.currencies.reduce(
    (sum, { total, other }) => sum + leftOutInBoth({ ...total, other }),
    0,
  );
  return (
    <p
      role="note"
      className="flex items-start gap-2 rounded-lg border border-signal bg-card px-3 py-2"
    >
      <EyeOff aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        <strong className="font-semibold">Counts what you leave out of reports.</strong>{' '}
        {count === 0
          ? 'There is nothing of that in these dates.'
          : `${linesOf(count)} here ${count === 1 ? 'is' : 'are'} normally not in these figures. A transfer counts as spending when money goes out, and as income when it comes in.`}
      </span>
    </p>
  );
}
