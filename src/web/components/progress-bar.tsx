interface ProgressBarProps {
  label: string;
  value: number;
  target: number;
  formatValue: (value: number) => string;
  /** Passing a `limit` is a warning; reaching a `goal` is good news. */
  kind?: 'limit' | 'goal';
  /** From which share of a limit the bar warns, in percent. */
  nearPercent?: number;
}

const NEAR_PERCENT = 80;

export function progressState(
  value: number,
  target: number,
  nearPercent = NEAR_PERCENT,
): 'under' | 'near' | 'over' {
  if (value > target) return 'over';
  return target > 0 && value * 100 >= target * nearPercent ? 'near' : 'under';
}

/** Progress to a target. Past the target, the bar rescales and a gap marks where the target was. */
export function ProgressBar({
  label,
  value,
  target,
  formatValue,
  kind = 'limit',
  nearPercent,
}: ProgressBarProps) {
  const state = progressState(value, target, nearPercent);
  const over = state === 'over';
  const scale = Math.max(value, target, 0) || 1;
  const width = (amount: number) => `${(Math.max(amount, 0) / scale) * 100}%`;
  const summary = [
    `${formatValue(value)} of ${formatValue(target)}`,
    over && `${formatValue(value - target)} over`,
  ].filter(Boolean);
  const fills = {
    goal: value >= target ? 'bg-money-in' : 'bg-chart-1',
    limit: state === 'near' ? 'bg-signal' : 'bg-chart-1',
  };
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap justify-between gap-x-3">
        <span className="min-w-0 font-medium">{label}</span>
        <span className="text-muted-foreground">
          {summary[0]}
          {over && (
            <strong className={kind === 'goal' ? 'text-money-in' : 'text-destructive'}>
              {' '}
              ({summary[1]})
            </strong>
          )}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={over ? 100 : Math.round((Math.max(value, 0) / scale) * 100)}
        aria-valuetext={summary.join(', ')}
        className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted"
      >
        <div className={fills[kind]} style={{ width: width(Math.min(value, target)) }} />
        {over && (
          <div
            className={kind === 'goal' ? 'bg-money-in/60' : 'bg-destructive'}
            style={{ width: width(value - Math.max(target, 0)) }}
          />
        )}
      </div>
    </div>
  );
}
