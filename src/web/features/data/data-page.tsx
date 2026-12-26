import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { Download, Upload } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import type { CheckedBackup, ReplacedDatabase } from '@/shared/data';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { PageShell } from '@/web/components/page-shell';
import { Button, buttonVariants } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { formatDate } from '@/web/lib/date-text';
import { fileSize } from '@/web/lib/file-size';
import { plural } from '@/web/lib/plural';
import {
  attachmentUsageQuery,
  giveUpRestore,
  replacedQuery,
  restoredQuery,
  useCheckBackup,
  useDeleteFilesOfDeleted,
  useDeleteReplaced,
  useRestore,
} from './queries';

const time = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeStyle: 'short' });
const exactTime = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeStyle: 'medium' });

const minuteOf = ({ replacedAt }: ReplacedDatabase) => time.format(new Date(replacedAt));

/** With the seconds when another was replaced in the same minute, to tell them apart. */
const whenReplaced = (kept: ReplacedDatabase, all: readonly ReplacedDatabase[]) =>
  all.some((other) => other.id !== kept.id && minuteOf(other) === minuteOf(kept))
    ? exactTime.format(new Date(kept.replacedAt))
    : minuteOf(kept);

export function DataPage() {
  const check = useCheckBackup();
  const restore = useRestore();
  const chooser = useRef<HTMLInputElement>(null);
  const chooserButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [isAsking, setIsAsking] = useState(false);
  const { data: replaced = [] } = useQuery(replacedQuery);
  const { data: restoredAt } = useQuery(restoredQuery);
  /** The replaced records that the check was about. Undefined for a file. */
  const source = check.variables;
  const goesBackTo =
    source && 'replacedId' in source
      ? replaced.find(({ id }) => id === source.replacedId)
      : undefined;
  const [toDelete, setToDelete] = useState<ReplacedDatabase | null>(null);
  /** The one that the question was about last. */
  const asked = useRef<string | null>(null);
  const remove = useDeleteReplaced(() => setToDelete(null));

  const ask = { onSuccess: () => setIsAsking(true) };
  function close() {
    setIsAsking(false);
    giveUpRestore();
  }

  return (
    <PageShell title="Data" description="Back up, restore or export your records.">
      <div className="max-w-3xl space-y-6">
        <Section
          title="Back up"
          text="One file with everything Open Fin knows, also what you attached, to restore here or on another machine. It is not encrypted, and holds the keys to your bank connections as plain text. Keep it where only you can read it."
        >
          <FileLink href="/api/data/backup">Download a backup</FileLink>
        </Section>

        <Section
          title="Restore"
          text="Puts the records of a backup in place of those you have now. The backup is checked first, and the records it replaces are kept, so that you can go back."
        >
          <input
            ref={chooser}
            type="file"
            aria-label="Backup file"
            accept=".gz,.tgz,.db,.sqlite"
            className="sr-only"
            tabIndex={-1}
            onChange={({ target }) => {
              const file = target.files?.[0];
              // So that choosing the same file again is a change too.
              target.value = '';
              if (file) check.mutate({ file }, ask);
            }}
          />
          <Button
            ref={chooserButton}
            variant="outline"
            className="data-disabled:opacity-50"
            disabled={check.isPending}
            // It has the focus, and gets it back when the question after the check is closed.
            focusableWhenDisabled
            onClick={() => chooser.current?.click()}
          >
            <Upload aria-hidden />
            {check.isPending ? 'Checking the backup…' : 'Choose a backup…'}
          </Button>
          {check.isError && (
            <p role="alert" className="w-full text-destructive">
              Nothing was restored. {check.error.message}
            </p>
          )}
          {restoredAt && (
            <p role="status" className="w-full">
              {`The restore is done. Since ${time.format(restoredAt)} your records are those you chose.`}
            </p>
          )}
        </Section>

        {replaced.length > 0 && (
          <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
            <div className="space-y-1">
              <h2 ref={heading} tabIndex={-1} className="text-base outline-none">
                Replaced records
              </h2>
              <p className="max-w-prose text-muted-foreground">
                What a restore replaced stays on the server until you delete it.
              </p>
            </div>
            <ul className="divide-y">
              {replaced.map((kept) => {
                const when = whenReplaced(kept, replaced);
                return (
                  <li key={kept.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="mr-auto">
                      {when} <span className="text-muted-foreground">({fileSize(kept.bytes)})</span>
                    </span>
                    <Button
                      variant="outline"
                      className="data-disabled:opacity-50"
                      disabled={check.isPending}
                      focusableWhenDisabled
                      aria-label={`Go back to the records replaced ${when}`}
                      onClick={() => check.mutate({ replacedId: kept.id }, ask)}
                    >
                      Go back…
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Delete the records replaced ${when}`}
                      onClick={() => {
                        asked.current = kept.id;
                        setToDelete(kept);
                      }}
                    >
                      Delete…
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <AttachedFiles />

        <Section
          title="Export"
          text="Your records as text, to read or to take elsewhere. These files cannot be restored, and what you attached is only in the backup. They always have the amounts, also while amounts are hidden on the screen."
        >
          <FileLink href="/api/data/export">Everything, as JSON</FileLink>
          <FileLink href="/api/transactions/export">Transactions, as CSV</FileLink>
        </Section>
      </div>

      <ConfirmDialog
        open={isAsking}
        onOpenChange={(open) => !open && close()}
        title="Replace all your records?"
        description={
          check.data && (
            <Summary
              found={check.data}
              goesBackTo={goesBackTo && whenReplaced(goesBackTo, replaced)}
            />
          )
        }
        confirmLabel="Replace my records"
        typeToConfirm="replace"
        anyCase
        destructive
        pending={restore.isPending}
        onConfirm={() =>
          check.data &&
          restore.mutate(check.data.id, {
            onError(error) {
              // It was given up elsewhere, or another took its place, so trying again leads nowhere.
              if (error instanceof ApiError && error.status === 404) setIsAsking(false);
            },
          })
        }
      />
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        finalFocus={() => {
          const deleted = remove.data?.id;
          if (!deleted || deleted !== asked.current) return null;
          // Its button goes, and with the last one the whole list, now or in a moment.
          const isLast = replaced.every(({ id }) => id === deleted);
          return isLast ? chooserButton.current : heading.current;
        }}
        title="Delete these replaced records?"
        description={
          toDelete &&
          `Those replaced ${whenReplaced(toDelete, replaced)} (${fileSize(toDelete.bytes)}). You can no longer go back to them after this.`
        }
        confirmLabel="Delete them"
        destructive
        pending={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </PageShell>
  );
}

/** Says what attached files take, and lets go of those that no page shows. */
function AttachedFiles() {
  const { data: usage } = useQuery(attachmentUsageQuery);
  const [isAsking, setIsAsking] = useState(false);
  const remove = useDeleteFilesOfDeleted(() => setIsAsking(false));
  const heading = useRef<HTMLHeadingElement>(null);
  // Without any there is nothing to say.
  if (!usage?.files) return null;
  const { files, bytes, ofDeleted, maxBytes } = usage;
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="space-y-1">
        <h2 ref={heading} tabIndex={-1} className="text-base outline-none">
          Attached files
        </h2>
        <p className="max-w-prose text-muted-foreground">
          {plural(files, 'file')} with {fileSize(bytes)}, of the {fileSize(maxBytes)} there is room
          for.
          {ofDeleted.files > 0 &&
            ` ${plural(ofDeleted.files, 'of them belongs', 'of them belong')} to transactions you deleted, with ${fileSize(ofDeleted.bytes)}.`}
        </p>
      </div>
      {ofDeleted.files > 0 && (
        <Button variant="outline" onClick={() => setIsAsking(true)}>
          Delete the files of deleted transactions…
        </Button>
      )}
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        // The button goes with the last of them.
        finalFocus={() => (remove.isSuccess ? heading.current : null)}
        title="Delete the files of deleted transactions?"
        description={`${plural(ofDeleted.files, 'file')} with ${fileSize(ofDeleted.bytes)}. You cannot undo this. Only records that a restore replaced, and backups, still have those that were in them.`}
        confirmLabel="Delete them"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </section>
  );
}

function Summary({ found, goesBackTo }: { found: CheckedBackup; goesBackTo?: string }) {
  const { createdAt, accounts, transactions, from, to, isUpgraded, files, missingFiles } = found;
  const dates = from && to && `, from ${formatDate(from)} to ${formatDate(to)}`;
  return (
    <>
      {goesBackTo
        ? `The records replaced ${goesBackTo} have `
        : createdAt
          ? `This backup from ${time.format(new Date(createdAt))} has `
          : 'This file has '}
      {plural(accounts, 'account')} and {plural(transactions, 'transaction')}
      {dates}
      {files > 0 && `, with ${plural(files, 'attached file')}`}.
      {missingFiles > 0 &&
        ` ${plural(missingFiles, 'attached file is', 'attached files are')} missing: neither ${goesBackTo ? 'with them' : 'in the backup'} nor on the server.`}
      {isUpgraded &&
        (goesBackTo
          ? ' They are from an older version of Open Fin and were brought up to date.'
          : ' It is from an older version of Open Fin and was brought up to date.')}{' '}
      Everything you have now is replaced, on every device, and kept under “Replaced records”.
    </>
  );
}

function Section(props: { title: string; text: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
      <div className="space-y-1">
        <h2 id={id} className="text-base">
          {props.title}
        </h2>
        <p className="max-w-prose text-muted-foreground">{props.text}</p>
      </div>
      <div className="flex flex-wrap gap-2">{props.children}</div>
    </section>
  );
}

function FileLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} download className={cn(buttonVariants({ variant: 'outline' }))}>
      <Download aria-hidden />
      {children}
    </a>
  );
}
