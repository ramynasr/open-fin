import { useQueryClient } from '@tanstack/react-query';
import { Component, type ReactNode } from 'react';
import { OverviewCard } from '@/web/components/overview-card';
import { ErrorState } from '@/web/components/states';
import type { OverviewCardEntry } from './registry';

interface CatchProps {
  children: ReactNode;
  fallback: (retry: () => void) => ReactNode;
}

class Catch extends Component<CatchProps, { hasFailed: boolean }> {
  override state = { hasFailed: false };
  static getDerivedStateFromError = () => ({ hasFailed: true });
  override render() {
    const { children, fallback } = this.props;
    return this.state.hasFailed ? fallback(() => this.setState({ hasFailed: false })) : children;
  }
}

/** Draws a card. When it throws, only its own place on the page says so. */
export function CardBoundary({ title, detail, Card }: OverviewCardEntry) {
  const client = useQueryClient();
  return (
    <Catch
      fallback={(retry) => (
        <OverviewCard title={title} link={{ to: detail }} query={nothingToLoad}>
          {() => (
            <ErrorState
              title={`${title} could not be shown`}
              description="The other cards still work, and so may the page behind this one."
              onRetry={() => {
                // The answer it could not draw would break it again. What other cards show stays.
                client.removeQueries({ type: 'inactive' });
                retry();
              }}
            />
          )}
        </OverviewCard>
      )}
    >
      <Card title={title} />
    </Catch>
  );
}

const nothingToLoad = { data: null, isError: false, refetch: () => Promise.reject() };
