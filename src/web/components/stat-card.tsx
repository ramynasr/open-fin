import { Link, type LinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { DeltaBadge, type DeltaBadgeProps } from './delta-badge';

interface StatCardProps {
  label: string;
  /** The formatted figure. */
  value: ReactNode;
  delta?: DeltaBadgeProps;
  /** A `Sparkline` of how the figure got here. */
  trend?: ReactNode;
  /** Makes the whole card a link to the detail. */
  link?: LinkProps;
}

/** One headline figure. */
export function StatCard({ label, value, delta, trend, link }: StatCardProps) {
  return (
    <div className="relative flex min-w-0 flex-col gap-1 rounded-xl border bg-card px-4 py-3.5 has-[a:hover]:border-input">
      <div className="text-muted-foreground">
        {link ? (
          <Link
            {...link}
            className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {label}
          </Link>
        ) : (
          label
        )}
      </div>
      <div className="-m-1 truncate p-1 text-2xl font-semibold proportional-nums font-stretch-[108%]">
        {value}
      </div>
      {delta && <DeltaBadge {...delta} />}
      {trend && <div className="mt-1.5 h-8">{trend}</div>}
    </div>
  );
}
