import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Tracker } from '@/shared/trackers';
import {
  type CardProps,
  cardLink,
  OtherCurrencies,
  OverviewCard,
} from '@/web/components/overview-card';
import { formatMonth } from '@/web/lib/date-text';
import { useToday } from '@/web/lib/today';
import { trackersQuery } from './queries';
import { MissingNotes, MonthSoFar, StateBadge } from './tracker-parts';

const shown = 4;

/** The first few trackers, for the overview. */
export function TrackersCard({ title }: CardProps) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/trackers' }}
      note={({ month }) => formatMonth(month)}
      query={useQuery(trackersQuery(useToday()))}
      isEmpty={({ trackers }) => trackers.length === 0}
      empty={
        <>
          Follow what you spend on a few things.{' '}
          <Link to="/trackers" className={cardLink}>
            Add a tracker
          </Link>
        </>
      }
      reserve="min-h-80"
    >
      {({ trackers }) => (
        <>
          <ul className="space-y-4">
            {trackers.slice(0, shown).map((tracker) => (
              <li key={tracker.id}>
                <Row tracker={tracker} />
              </li>
            ))}
          </ul>
          {trackers.length > shown && (
            <p>
              <Link to="/trackers" className={cardLink}>
                All {trackers.length} trackers
              </Link>
            </p>
          )}
        </>
      )}
    </OverviewCard>
  );
}

function Row({ tracker }: { tracker: Tracker }) {
  const { id, name, settings, figures } = tracker;
  return (
    <Link
      to="/trackers/$trackerId"
      params={{ trackerId: id }}
      className="block space-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {settings && figures ? (
        <>
          <MonthSoFar
            label={name}
            figures={figures}
            currency={settings.currency}
            target={settings.monthlyTarget}
          />
          {figures.state !== 'under' && (
            <StateBadge figures={figures} target={settings.monthlyTarget} />
          )}
          <OtherCurrencies amounts={figures.others.month} />
        </>
      ) : (
        <span className="font-medium">{name}</span>
      )}
      <MissingNotes tracker={tracker} />
    </Link>
  );
}
