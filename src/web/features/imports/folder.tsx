import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { type FormEvent, useId, useRef, useState } from 'react';
import { doneFolder, type ImportFolder, type ImportFolderStatus } from '@/shared/imports';
import { Field } from '@/web/components/field';
import { ErrorState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { Input } from '@/web/components/ui/input';
import { Switch } from '@/web/components/ui/switch';
import { folderFileText } from './labels';
import { folderQuery, useFolderNews, useSaveFolder } from './queries';

/** The folder that Open Fin reads new files from by itself. */
export function WatchedFolder() {
  const { data, error, refetch } = useQuery(folderQuery);
  useFolderNews(data);
  if (!data && !error) return null;
  return (
    <section aria-labelledby="folder-heading" className="space-y-3">
      <div className="space-y-1">
        <h2 id="folder-heading" className="text-base">
          Watched folder
        </h2>
        <p className="text-muted-foreground">
          Statements that you save to this folder come in by themselves, and wait above for you to
          check, unless you choose otherwise below.
        </p>
      </div>
      {data ? (
        <div className="space-y-4 rounded-xl border bg-card px-4 py-4 sm:px-5">
          <PathForm folder={data} />
          {data.path !== null && <Watching folder={data} />}
        </div>
      ) : (
        <ErrorState
          title="Your watched folder could not load"
          description={error?.message ?? ''}
          onRetry={() => void refetch()}
        />
      )}
    </section>
  );
}

function PathForm({ folder: { path } }: { folder: ImportFolderStatus }) {
  const [text, setText] = useState(path ?? '');
  const [missing, setMissing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const save = useSaveFolder();
  const isWatched = path !== null;

  function watch(path: string | null) {
    save.mutate(
      { path },
      {
        // The server makes a whole path of one with "~".
        onSuccess: (saved) => setText(saved.path ?? ''),
        // The button is gone, or has nothing left to do.
        onSettled: () => input.current?.focus(),
      },
    );
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || text.trim() === path) return;
    setMissing(!text.trim());
    if (text.trim()) watch(text);
    else input.current?.focus();
  }
  return (
    <form noValidate onSubmit={submit} className="space-y-3">
      <Field
        label="Folder"
        hint="Its whole path on the computer that Open Fin runs on. Use one that is only for this."
        error={missing ? 'Enter the folder' : save.error?.message}
      >
        {(control) => (
          <Input
            {...control}
            ref={input}
            className="max-w-xl max-md:h-10"
            placeholder="Such as “~/Downloads/Statements”"
            maxLength={1000}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            // It gets the whole path once that is saved, in place of what is typed by then.
            readOnly={save.isPending}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setMissing(false);
              save.reset();
            }}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          variant="outline"
          // The shared button only dims when it cannot take focus.
          className="max-md:h-10 data-disabled:opacity-50"
          disabled={save.isPending || (isWatched && text.trim() === path)}
          focusableWhenDisabled
        >
          {isWatched ? 'Watch this one instead' : 'Watch this folder'}
        </Button>
        {isWatched && (
          <Button
            variant="ghost"
            className="max-md:h-10"
            disabled={save.isPending}
            focusableWhenDisabled
            onClick={() => watch(null)}
          >
            Stop watching
          </Button>
        )}
      </div>
    </form>
  );
}

function Watching({ folder }: { folder: ImportFolderStatus }) {
  const { error, files } = folder;
  const save = useSaveFolder();
  // A choice shows at once, and the next one builds on it.
  const { autoSave, moveDone } = { ...folder, ...(save.isPending && save.variables) };
  const change = (values: Partial<ImportFolder>) => save.mutate({ autoSave, moveDone, ...values });
  return (
    <>
      <div className="space-y-3">
        <Choice
          label="Import by itself what needs no check"
          hint="Only a file that says which account it is of, is read in a way you agreed to before, and has nothing to point out. An OFX or QFX file counts as agreed to once you have imported one of that account yourself. You can undo each one."
          isOn={autoSave}
          onChange={(isOn) => change({ autoSave: isOn })}
        />
        <Choice
          label={`Move imported files to “${doneFolder}” in this folder`}
          hint="Your files are not touched otherwise."
          isOn={moveDone}
          onChange={(isOn) => change({ moveDone: isOn })}
        />
        {save.error && (
          <p role="alert" className="text-destructive">
            {save.error.message}
          </p>
        )}
      </div>
      <p role="status" className={error ? 'text-destructive' : 'text-muted-foreground'}>
        {error ? `${error} Open Fin keeps trying.` : 'Open Fin looks at it every few seconds.'}
      </p>
      {files.length > 0 && (
        <ul aria-label="Files in the folder" className="max-h-64 divide-y overflow-y-auto border-t">
          {files.map(({ name, state, message }) => (
            // Two names can be the same once the numbers in them are cut.
            <li key={`${name} ${state} ${message}`} className="py-2">
              <span className="block truncate font-medium">{name}</span>
              <span
                className={cn(
                  'text-xs',
                  state === 'failed' || state === 'stuck'
                    ? 'text-destructive'
                    : 'text-muted-foreground',
                )}
              >
                {folderFileText(state, message)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Choice({
  label,
  hint,
  isOn,
  onChange,
}: {
  label: string;
  hint: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        className="mt-0.5"
        aria-describedby={`${id}hint`}
        checked={isOn}
        onCheckedChange={onChange}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <p id={`${id}hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      </div>
    </div>
  );
}
