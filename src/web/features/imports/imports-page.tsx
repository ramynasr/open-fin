import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { cn } from 'cn';
import { FileInput, FileUp, Trash2 } from 'lucide-react';
import { type DragEvent, useCallback, useId, useMemo, useRef, useState } from 'react';
import { type ImportBatch, type ImportProfile, maxOwnFileBytes } from '@/shared/imports';
import { AccountPicker } from '@/web/components/account-picker';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { type DataColumn, DataTable } from '@/web/components/data-table';
import { Field } from '@/web/components/field';
import { PageShell } from '@/web/components/page-shell';
import { EmptyState, ErrorState, LoadingState } from '@/web/components/states';
import { Badge } from '@/web/components/ui/badge';
import { Button } from '@/web/components/ui/button';
import { useReference } from '@/web/lib/reference';
import { WatchedFolder } from './folder';
import {
  describeCounts,
  describeDays,
  formatMoment,
  formatTime,
  nameOf,
  statusLabels,
} from './labels';
import { batchesQuery, profilesQuery, useDeleteProfile, useUpload } from './queries';
import { useThrowAway } from './throw-away';
import { useUndo } from './undo';

/** `accountId` is the account the owner came from. */
export function ImportsPage({ accountId }: { accountId?: string }) {
  return (
    <PageShell
      title="Import"
      description="Bring in statement files from your bank. You see every row before anything is saved, unless you choose otherwise for a folder."
    >
      <div className="space-y-8">
        <Upload key={accountId} startAccountId={accountId ?? null} />
        <Batches />
        <WatchedFolder />
        <Profiles />
      </div>
    </PageShell>
  );
}

function Upload({ startAccountId }: { startAccountId: string | null }) {
  const navigate = useNavigate();
  const [accountId, setAccountId] = useState(startAccountId);
  const [isOver, setIsOver] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const upload = useUpload();

  function take(files: FileList | null) {
    const [file, ...others] = files ?? [];
    if (!file || upload.isPending) return;
    upload.reset();
    if (others.length > 0) setRefused('Choose one file at a time.');
    else if (file.size > maxOwnFileBytes) {
      setRefused('This file is too large. Files can have 10 MB, and an export of Open Fin 25 MB.');
    } else {
      setRefused(null);
      upload.mutate(
        { file, accountId },
        {
          // Only for someone who is still on this page.
          onSuccess: ({ id }) =>
            void navigate({ to: '/settings/import/$importId', params: { importId: id } }),
        },
      );
    }
    // Choosing the same file again is a change too, for example after it was corrected.
    if (input.current) input.current.value = '';
  }
  const drag = (over: boolean) => (event: DragEvent) => {
    event.preventDefault();
    setIsOver(over);
  };
  const error = refused ?? upload.error?.message;

  return (
    <section aria-label="Choose a file" className="space-y-3">
      <div className="max-w-sm">
        <Field label="Account">
          <AccountPicker
            label="Account"
            placeholder="Decide after reading the file"
            value={accountId}
            onChange={setAccountId}
          />
        </Field>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: dropping is an extra, the button does the same */}
      <div
        onDragOver={drag(true)}
        onDragLeave={drag(false)}
        onDrop={(event) => {
          drag(false)(event);
          take(event.dataTransfer.files);
        }}
        className={cn(
          'flex flex-col items-start gap-3 rounded-xl border border-dashed border-input bg-card px-5 py-8 sm:px-8',
          isOver && 'border-ring bg-accent',
        )}
      >
        <FileUp aria-hidden className="size-6 text-muted-foreground" strokeWidth={1.75} />
        <p id={hintId} className="text-muted-foreground">
          Drop a CSV, OFX or QFX file here, or choose one. An export of transactions from Open Fin
          works too. It stays on your own server.
        </p>
        <input
          ref={input}
          type="file"
          accept=".csv,.txt,.ofx,.qfx"
          aria-label="Statement file"
          tabIndex={-1}
          className="sr-only"
          onChange={(event) => take(event.target.files)}
        />
        <Button
          aria-describedby={hintId}
          disabled={upload.isPending}
          focusableWhenDisabled
          className="max-md:h-10"
          onClick={() => input.current?.click()}
        >
          {upload.isPending ? 'Reading the file…' : 'Choose a file'}
        </Button>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

const keyHelp = 'U undoes an import, and T throws away one that waits for you.';

function Batches() {
  const { data, error, isPending, refetch, hasNextPage, isFetching, fetchNextPage } =
    useInfiniteQuery(batchesQuery);
  const accounts = useReference().data?.accounts;
  const rows = useMemo(() => data?.pages.flatMap(({ items }) => items) ?? [], [data]);
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const { ask, isAsking, dialog } = useUndo();
  const throwAway = useThrowAway({ focus: () => heading.current });
  const actionOf = (batch: ImportBatch) => (
    <BatchAction batch={batch} disabled={isAsking} onUndo={ask} onThrowAway={throwAway.ask} />
  );

  const scopeOf = useCallback(
    ({ source, accountIds, firstDate, lastDate }: ImportBatch) =>
      [
        source === 'folder' && 'From your folder',
        accountIds.flatMap((id) => accounts?.find((item) => item.id === id)?.name ?? []).join(', '),
        describeDays(firstDate, lastDate),
      ]
        .filter(Boolean)
        .join(' · '),
    [accounts],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: what the buttons do is the same in every render
  const columns = useMemo(
    (): DataColumn<ImportBatch>[] => [
      {
        id: 'file',
        header: 'File',
        sortable: false,
        cell: (batch) => (
          <>
            <BatchLink batch={batch} />
            <span className="block truncate text-xs text-muted-foreground">{scopeOf(batch)}</span>
          </>
        ),
      },
      {
        id: 'result',
        header: 'Result',
        sortable: false,
        cell: (batch) => <Result batch={batch} />,
      },
      {
        id: 'when',
        header: 'Read on',
        sortable: false,
        width: 130,
        cell: ({ createdAt }) => (
          <>
            <span className="block">{formatMoment(createdAt)}</span>
            <span className="block text-xs text-muted-foreground">{formatTime(createdAt)}</span>
          </>
        ),
      },
      {
        id: 'actions',
        header: 'Actions',
        sortable: false,
        align: 'end',
        width: 135,
        cell: actionOf,
      },
    ],
    [scopeOf, isAsking],
  );

  return (
    <section aria-labelledby="imports-heading" className="space-y-3">
      <h2
        id="imports-heading"
        ref={heading}
        tabIndex={-1}
        className="text-base outline-none focus-visible:underline"
      >
        Earlier imports
      </h2>
      <DataTable
        label="Earlier imports"
        rows={rows}
        columns={columns}
        getRowId={({ id }) => id}
        getRowLabel={nameOf}
        density="comfortable"
        className="max-h-128"
        manualSort
        keyHelp={keyHelp}
        cardKeyHelp={keyHelp}
        loading={isPending}
        error={
          error &&
          !data && (
            <ErrorState
              title="Your imports could not load"
              description={error.message}
              onRetry={() => void refetch()}
            />
          )
        }
        empty={
          <EmptyState
            icon={FileInput}
            title="Nothing imported yet"
            description="Download a statement from your bank as CSV, OFX or QFX, and choose it above."
          />
        }
        // While the list refreshes, the next page has to wait: asking for it would stop the refresh.
        // Not `moreRows`, because this says that more could not load after any failed request.
        more={hasNextPage ? (isFetching ? 'loading' : error ? 'error' : 'idle') : undefined}
        onEndReached={() => void fetchNextPage()}
        onRowActivate={({ id }) =>
          void navigate({ to: '/settings/import/$importId', params: { importId: id } })
        }
        renderCard={(batch) => (
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <BatchLink batch={batch} />
              <span className="block text-xs text-muted-foreground">{scopeOf(batch)}</span>
              <span className="block text-xs text-muted-foreground">
                {`Read on ${formatMoment(batch.createdAt)}, ${formatTime(batch.createdAt)}`}
              </span>
              <Result batch={batch} />
            </div>
            {actionOf(batch)}
          </div>
        )}
      />
      {dialog}
      {throwAway.dialog}
    </section>
  );
}

/** What Enter does to its row. Like everything in the table it is no Tab stop. */
const BatchLink = ({ batch }: { batch: ImportBatch }) => (
  <Link
    to="/settings/import/$importId"
    params={{ importId: batch.id }}
    tabIndex={-1}
    className="tap-text block truncate rounded-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
  >
    {nameOf(batch)}
  </Link>
);

const Result = ({ batch: { status, counts } }: { batch: ImportBatch }) => (
  <span className="flex min-w-0 items-center gap-2">
    {status !== 'committed' && (
      <Badge variant={status === 'preview' ? 'default' : 'secondary'}>{statusLabels[status]}</Badge>
    )}
    {status === 'committed' && counts && (
      <span className="truncate text-muted-foreground">{describeCounts(counts)}</span>
    )}
  </span>
);

/** Undoes one that is in place, or throws away one that waits. */
function BatchAction({
  batch,
  disabled,
  onUndo,
  onThrowAway,
}: {
  batch: ImportBatch;
  disabled: boolean;
  onUndo: (batch: ImportBatch) => void;
  onThrowAway: (batch: ImportBatch) => void;
}) {
  if (batch.status === 'preview') {
    return (
      <Button
        variant="outline"
        className="max-md:h-10"
        tabIndex={-1}
        aria-keyshortcuts="T"
        title="Throw away (T)"
        aria-label={`Throw away ${nameOf(batch)}`}
        onClick={() => onThrowAway(batch)}
      >
        Throw away…
      </Button>
    );
  }
  if (batch.status !== 'committed') return null;
  return (
    <Button
      variant="outline"
      className="max-md:h-10"
      disabled={disabled}
      focusableWhenDisabled
      tabIndex={-1}
      aria-keyshortcuts="U"
      title="Undo (U)"
      aria-label={`Undo ${nameOf(batch)}`}
      onClick={() => onUndo(batch)}
    >
      Undo…
    </Button>
  );
}

function Profiles() {
  const { data, error, refetch } = useQuery(profilesQuery);
  const accounts = useReference().data?.accounts;
  const heading = useRef<HTMLHeadingElement>(null);
  const remove = useDeleteProfile();
  const [asked, setAsked] = useState<ImportProfile>();
  const [isOpen, setIsOpen] = useState(false);
  /** One without a name has that of its account or its bank, which others can have too. */
  const titleOf = ({ name, unnamed }: ImportProfile) => (unnamed ? nameOf(unnamed) : name);
  const scopeOf = ({ name, accountId, mapping, unnamed }: ImportProfile) =>
    [
      unnamed && accountId === null && name !== unnamed.fileName && name,
      accounts?.find(({ id }) => id === accountId)?.name ?? 'Any account',
      mapping.format.toUpperCase(),
      unnamed && `saved on ${formatMoment(unnamed.savedAt)}, ${formatTime(unnamed.savedAt)}`,
    ]
      .filter(Boolean)
      .join(' · ');
  // The dialog is still open when the last one goes, and then the heading has the focus.
  if (data?.items.length === 0 && remove.isIdle) return null;
  return (
    <section aria-labelledby="profiles-heading" className="space-y-2">
      <h2
        id="profiles-heading"
        ref={heading}
        tabIndex={-1}
        className="text-base outline-none focus-visible:underline"
      >
        Saved ways to read a file
      </h2>
      {!data && error && (
        <ErrorState
          title="Your saved ways could not load"
          description={error.message}
          onRetry={() => void refetch()}
        />
      )}
      {!data && !error && <LoadingState label="Loading your saved ways" />}
      {data?.items.length === 0 && <p className="text-muted-foreground">None are left.</p>}
      <ul className="divide-y rounded-xl border bg-card empty:hidden">
        {data?.items.map((profile) => (
          <li key={profile.id} className="flex items-center gap-3 px-4 py-2">
            <span className={cn('min-w-0 flex-1', profile.unnamed ? 'wrap-anywhere' : 'truncate')}>
              <span>{titleOf(profile)}</span>
              <span className="text-muted-foreground">{` · ${scopeOf(profile)}`}</span>
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="max-md:size-10"
              aria-label={`Forget ${titleOf(profile)}${profile.unnamed ? ` · ${scopeOf(profile)}` : ''}`}
              onClick={() => {
                remove.reset();
                setAsked(profile);
                setIsOpen(true);
              }}
            >
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
      {asked && (
        <ConfirmDialog
          open={isOpen}
          onOpenChange={setIsOpen}
          title={`Forget “${titleOf(asked)}”?`}
          description={`${scopeOf(asked)}. You may be asked again how to read the next file like this. What you imported stays as it is.`}
          confirmLabel="Forget it"
          destructive
          pending={remove.isPending}
          // The button that opened this goes with the way.
          finalFocus={() => (remove.isSuccess ? heading.current : null)}
          onConfirm={() => remove.mutate(asked.id, { onSettled: () => setIsOpen(false) })}
        />
      )}
    </section>
  );
}
