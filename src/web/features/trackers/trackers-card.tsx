import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Tracker } from '@/shared/trackers';
import { type CardProps, cardLink, OverviewCard } from '@/web/components/overview-card';
import { formatMonth } from '@/web/lib/date-text';
import { trackersQuery } from './queries';
import { MonthSoFar, StateBadge, TrackerNotes } from './tracker-parts';

/** The first few trackers, for the overview. */
export function TrackersCard({ title, most = 4 }: CardProps & { most?: number }) {
  return (
    <OverviewCard
      title={title}
      link={{ to: '/trackers' }}
      note={({ month }) => formatMonth(month)}
      query={useQuery(trackersQuery())}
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
            {trackers.slice(0, most).map((tracker) => (
              <li key={tracker.id}>
                <Row tracker={tracker} />
              </li>
            ))}
          </ul>
          {trackers.length > most && (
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
        </>
      ) : (
        <>
          <span className="font-medium">{name}</span>
          <TrackerNotes tracker={tracker} />
        </>
      )}
    </Link>
  );
}
