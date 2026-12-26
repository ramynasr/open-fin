import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Link2, Plus } from 'lucide-react';
import type { SyncConnection } from '@/shared/sync';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { type DialogProps, useDialogs } from '../records/changes';
import { AmountsDialog } from './amounts-dialog';
import { type Ask, ConnectionCard } from './connection-card';
import { MapDialog } from './map-dialog';
import { Outdated } from './outdated';
import { connectionsQuery, useDeleteConnection } from './queries';
import { TokenDialog } from './token-dialog';
import { WaitingPanel } from './waiting-panel';

type Asked = { name: 'add' } | (Parameters<Ask>[0] & { connection: SyncConnection });

const addButtonId = 'connect-a-bank';

/** The host, with a number for the second one there and so on. The oldest one comes first. */
function nameOf({ id, host }: SyncConnection, all: SyncConnection[]) {
  const place = all.filter((other) => other.host === host).findIndex((other) => other.id === id);
  return place > 0 ? `${host} (${place + 1})` : host;
}

export function ConnectionsPage() {
  const { data, isError, refetch } = useQuery(connectionsQuery);
  const { shown, key, open, props } = useDialogs<Asked>();
  const connections = data?.connections ?? [];
  const provider = data?.offers[0] ?? 'simplefin';
  const taken = new Set(
    connections.flatMap(({ links }) => links.flatMap(({ account }) => account?.id ?? [])),
  );
  const addButton = data && (
    <Button id={addButtonId} onClick={() => open({ name: 'add' })}>
      <Plus />
      Connect a bank
    </Button>
  );
  return (
    <PageShell
      title="Connections"
      description="Links that fetch transactions from your bank for you, once a day and when you ask."
      actions={addButton}
    >
      {data && isError && (
        <Outdated onRetry={() => void refetch()}>
          This page could not refresh, so what it shows may be out of date.
        </Outdated>
      )}
      {data ? (
        connections.length > 0 ? (
          <div className="max-w-4xl space-y-6">
            <p className="max-w-prose text-muted-foreground">
              The first rows of each account wait here until you have checked them. After that, what
              a sync brings is added to your accounts by itself. You can undo each time under{' '}
              <Link to="/settings/import" className="tap-text underline underline-offset-4">
                Import
              </Link>
              .
            </p>
            {connections.map((connection) => (
              <ConnectionCard
                key={connection.id}
                connection={connection}
                name={nameOf(connection, connections)}
                ask={(dialog) => open({ ...dialog, connection })}
              />
            ))}
          </div>
        ) : (
          <NoConnections />
        )
      ) : isError ? (
        <ErrorState title="Your connections could not load" onRetry={() => void refetch()} />
      ) : (
        <LoadingState />
      )}
      {shown?.name === 'add' && <TokenDialog key={key} provider={provider} {...props} />}
      {shown && shown.name !== 'add' && (
        <ConnectionDialog key={key} asked={shown} all={connections} taken={taken} {...props} />
      )}
    </PageShell>
  );
}

const NoConnections = () => (
  <div className="max-w-4xl space-y-6">
    <EmptyState
      icon={Link2}
      title="No bank is connected"
      description="You can always import files from your bank. A connection saves you that work, but banks do break them now and then."
    />
    <section aria-label="What you need" className="space-y-2">
      <h2 className="text-base">What you need</h2>
      <ol className="max-w-prose list-decimal space-y-2 pl-5">
        <li>
          An account at a provider that works with the SimpleFIN protocol, often called a bridge.
          You sign up there yourself, and most ask for a small fee.
        </li>
        <li>
          Your bank, linked at that provider. You sign in to your bank there. Open Fin never sees
          your bank password. Some banks list their credit cards separately, so link both.
        </li>
        <li>
          A setup token from the provider. Paste it here once, and choose where each account goes.
        </li>
      </ol>
    </section>
  </div>
);

/** The dialogs about one connection. They show it as it is now, and as it was once it is gone. */
function ConnectionDialog({
  asked,
  all,
  taken,
  ...props
}: DialogProps & {
  asked: Exclude<Asked, { name: 'add' }>;
  all: SyncConnection[];
  taken: ReadonlySet<string>;
}) {
  const connection = all.find(({ id }) => id === asked.connection.id) ?? asked.connection;
  const name = nameOf(connection, all);
  const remove = useDeleteConnection(connection, name);
  if (asked.name === 'relink') {
    return <TokenDialog provider={connection.provider} connection={connection} {...props} />;
  }
  if (asked.name === 'delete') {
    return (
      <ConfirmDialog
        {...props}
        title={`Delete the connection to ${name}?`}
        description="Its access is erased here, with its history and the rows that wait. Your accounts and transactions stay. To end the access for good, remove it at your provider too."
        confirmLabel="Delete connection"
        destructive
        pending={remove.isPending}
        // The menu that opened this goes with the connection.
        finalFocus={() => (remove.isSuccess ? document.getElementById(addButtonId) : null)}
        onConfirm={() => remove.mutate(undefined, { onSettled: () => props.onOpenChange(false) })}
      />
    );
  }
  if (!('linkId' in asked)) return null;
  const link = connection.links.find(({ id }) => id === asked.linkId);
  if (!link) return null;
  if (asked.name === 'amounts') {
    return <AmountsDialog link={link} host={connection.host} {...props} />;
  }
  if (asked.name === 'waiting') return <WaitingPanel link={link} {...props} />;
  return <MapDialog link={link} taken={taken} {...props} />;
}
