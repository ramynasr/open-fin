import { useQuery } from '@tanstack/react-query';
import { Paperclip, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { type Attachment, attachmentTypes } from '@/shared/attachments';
import { ConfirmDialog } from '@/web/components/confirm-dialog';
import { Button } from '@/web/components/ui/button';
import { fileSize } from '@/web/lib/file-size';
import { plural } from '@/web/lib/plural';
import { useIsHere } from '@/web/lib/use-is-here';
import { attachmentsQuery, useAttach, useDeleteAttachment } from './queries';

const accepted = Object.entries(attachmentTypes)
  .flatMap(([type, endings]) => [type, ...endings.map((ending) => `.${ending}`)])
  .join(',');

/** The files of a transaction that is there already. They change at once, and not with its form. */
export function AttachmentsField({ transactionId }: { transactionId: string }) {
  const labelId = useId();
  const chooser = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const isHere = useIsHere();
  const { data: files, isError, refetch } = useQuery(attachmentsQuery(transactionId));
  const [problems, setProblems] = useState<string[]>([]);
  const attach = useAttach(transactionId, (refused) => {
    if (isHere()) setProblems(refused);
    else for (const text of refused) toast.error(text);
  });
  const [toDelete, setToDelete] = useState<Attachment | null>(null);
  const [isAsking, setAsking] = useState(false);
  const remove = useDeleteAttachment(
    () => setAsking(false),
    (message) => toast.error(message),
  );
  const isDeleted = remove.isSuccess && remove.variables === toDelete?.id;

  return (
    <section aria-labelledby={labelId} className="space-y-1.5">
      <h3 id={labelId} className="font-medium">
        Files
      </h3>
      {isError && !files && (
        <p role="alert" className="text-destructive">
          The files could not load.{' '}
          <Button variant="link" className="h-auto p-0" onClick={() => void refetch()}>
            Try again
          </Button>
        </p>
      )}
      {files && files.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {files.map((file) => (
            <li key={file.id} className="flex items-center gap-2 py-1 pr-1 pl-3">
              <div className="min-w-0 flex-1">
                {file.isMissing ? (
                  <span className="wrap-anywhere">
                    {file.fileName}{' '}
                    <span className="text-destructive">(missing on the server)</span>
                  </span>
                ) : (
                  <a
                    href={`/api/attachments/${file.id}/file`}
                    download
                    className="tap-text wrap-anywhere underline underline-offset-4"
                  >
                    {file.fileName}
                  </a>
                )}{' '}
                <span className="text-xs text-muted-foreground">{fileSize(file.size)}</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="max-md:size-11"
                aria-label={`Delete ${file.fileName}…`}
                title="Delete…"
                onClick={() => {
                  setToDelete(file);
                  setAsking(true);
                }}
              >
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={chooser}
        type="file"
        multiple
        accept={accepted}
        aria-label="Files to attach"
        className="sr-only"
        tabIndex={-1}
        onChange={({ target }) => {
          const chosen = [...(target.files ?? [])];
          // So that choosing the same file again is a change too.
          target.value = '';
          setProblems([]);
          if (chosen.length > 0) attach.mutate(chosen);
        }}
      />
      <Button
        ref={button}
        variant="outline"
        size="sm"
        className="data-disabled:opacity-50"
        disabled={attach.isPending}
        // It has the focus, and keeps it for the next file.
        focusableWhenDisabled
        onClick={() => chooser.current?.click()}
      >
        <Paperclip aria-hidden />
        {attach.isPending
          ? `Attaching ${plural(attach.variables.length, 'file')}…`
          : 'Attach files…'}
      </Button>
      {problems.length > 0 && (
        <ul role="alert" className="text-xs text-destructive">
          {problems.map((text) => (
            <li key={text} className="wrap-anywhere">
              {text}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">
        PDF or images, up to 20 MB each. They are attached at once, without saving.
      </p>
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setAsking}
        // Its own button is gone with the file.
        finalFocus={() => (isDeleted ? button.current : null)}
        title="Delete this file?"
        description={`${toDelete?.fileName} is deleted at once, also when you do not save the transaction. You cannot undo this. Only records that a restore replaced, and backups, still have it if it was in them.`}
        confirmLabel="Delete file"
        destructive
        pending={remove.isPending}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
      />
    </section>
  );
}
