import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ErrorState, LoadingState } from '@/web/components/states';
import { formatMonth } from '@/web/lib/date-text';
import { trackersQuery } from './queries';
import { MonthSoFar, StateBadge, TrackerNotes } from './tracker-parts';

const link =
  'rounded-sm underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring';

/** The first few trackers, for the overview. It loads its own data and needs nothing around it. */
export function TrackersCard({ most = 4 }: { most?: number }) {
  const { data, isError, refetch } = useQuery(trackersQuery());
  const trackers = data?.trackers ?? [];
  return (
    <section aria-label="Trackers" className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-base">
          <Link to="/trackers" className={link}>
            Trackers
          </Link>
        </h2>
        {data && <span className="text-xs text-muted-foreground">{formatMonth(data.month)}</span>}
      </div>
      {data ? (
        trackers.length === 0 ? (
          <p className="text-muted-foreground">
            Follow what you spend on a few things.{' '}
            <Link to="/trackers" className={link}>
              Add a tracker
            </Link>
          </p>
        ) : (
          <>
            <ul className="space-y-4">
              {trackers.slice(0, most).map((tracker) => (
                <li key={tracker.id}>
                  <Link
                    to="/trackers/$trackerId"
                    params={{ trackerId: tracker.id }}
                    className="block space-y-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {tracker.settings && tracker.figures ? (
                      <>
                        <MonthSoFar
                          label={tracker.name}
                          figures={tracker.figures}
                          currency={tracker.settings.currency}
                          target={tracker.settings.monthlyTarget}
                        />
                        {tracker.figures.state !== 'under' && (
                          <StateBadge
                            figures={tracker.figures}
                            target={tracker.settings.monthlyTarget}
                          />
                        )}
                      </>
                    ) : (
                      <>
                        <span className="font-medium">{tracker.name}</span>
                        <TrackerNotes tracker={tracker} />
                      </>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
            {trackers.length > most && (
              <Link to="/trackers" className={link}>
                All {trackers.length} trackers
              </Link>
            )}
          </>
        )
      ) : isError ? (
        <ErrorState title="Your trackers could not load" onRetry={() => void refetch()} />
      ) : (
        <LoadingState label="Loading your trackers" />
      )}
    </section>
  );
}
