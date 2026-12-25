import { cn } from 'cn';
import { ArrowDown, ArrowUp, Equal } from 'lucide-react';

type Direction = 'up' | 'down';

export interface DeltaBadgeProps {
  /** The signed difference, or null when there is nothing to compare with. */
  change: number | null;
  /** Formats the size of the change. The direction is shown beside it, so it gets no sign. */
  formatValue: (value: number) => string;
  /** Which way is good news: `down` for spending, `up` for income. Without it, neither is. */
  goodWhen?: Direction;
  /** What it is compared with, for example "on last month". */
  context?: string;
}

export function deltaTone(change: number, goodWhen?: Direction): 'good' | 'bad' | 'neutral' {
  if (change === 0 || !goodWhen) return 'neutral';
  return change > 0 === (goodWhen === 'up') ? 'good' : 'bad';
}

const tones = { good: 'text-money-in', bad: 'text-destructive', neutral: 'text-foreground' };

export function DeltaBadge({ change, formatValue, goodWhen, context }: DeltaBadgeProps) {
  if (change === null) return <span className="text-xs text-muted-foreground">No comparison</span>;
  const Icon = change > 0 ? ArrowUp : change < 0 ? ArrowDown : Equal;
  const direction = change > 0 ? 'Up ' : change < 0 ? 'Down ' : 'No change, ';
  return (
    <span className="text-xs text-muted-foreground">
      <span className={cn('font-semibold', tones[deltaTone(change, goodWhen)])}>
        <Icon aria-hidden className="mr-0.5 inline size-3.5 align-[-2px]" />
        <span className="sr-only">{direction}</span>
        {formatValue(Math.abs(change))}
      </span>
      {context && ` ${context}`}
    </span>
  );
}
