import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { credential, type SyncConnection, type SyncProviderId } from '@/shared/sync';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { Input } from '@/web/components/ui/input';
import { api, send } from '@/web/lib/api';
import { FormFields } from '../accounts/form-field';
import type { DialogProps } from '../records/changes';
import { showConnection } from './queries';

const hints: Record<SyncProviderId, string> = {
  simplefin:
    'It is one long line of letters and digits, and works only once. Open Fin does not show it again.',
  mock: 'This copy of Open Fin has demo banks only. Type demo, or demo-failing for a first sync that fails.',
};

/** Not every message ends in a full stop. */
const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

type TokenDialogProps = DialogProps & {
  provider: SyncProviderId;
  /** The connection that gets a new token. Without it, a new connection is made. */
  connection?: SyncConnection;
};

/**
 * Takes a setup token. The text lives in the field and nowhere else: it is taken out as it is sent,
 * so that no state of the form, the page or the request keeps it.
 */
export function TokenDialog({ provider, connection, ...dialog }: TokenDialogProps) {
  const client = useQueryClient();
  const field = useRef<HTMLInputElement>(null);
  const take = () => {
    const pasted = field.current?.value ?? '';
    if (field.current) field.current.value = '';
    return pasted;
  };
  const save = useMutation({
    // Without variables, because a mutation remembers those.
    mutationFn: () =>
      connection
        ? send(
            api.sync.connections[':id'].relink.$post({
              param: { id: connection.id },
              json: { credential: take() },
            }),
          )
        : send(api.sync.connections.$post({ json: { provider, credential: take() } })),
    onSuccess: (saved) => {
      showConnection(client, saved);
      dialog.onOpenChange(false);
      if (saved.lastError) toast.warning(`Connected, but: ${saved.lastError}`);
      else toast.success(`Connected to ${saved.host}`);
    },
  });
  const { isError } = save;
  // Only now can the field take the focus: it is locked until the answer is there.
  useEffect(() => {
    if (isError) field.current?.focus();
  }, [isError]);
  /** Why it cannot be a token at all. It never says what was pasted. */
  const [problem, setProblem] = useState<string>();
  function submit() {
    const { error } = credential.safeParse(field.current?.value ?? '');
    setProblem(error?.issues[0]?.message);
    if (!error) return save.mutate();
    save.reset();
    field.current?.focus();
  }
  return (
    <FormDialog
      {...dialog}
      title={connection ? 'Link again' : 'Connect a bank'}
      description={
        connection
          ? 'Your accounts here, the history and the rows that wait all stay. With a token from another provider you check each account again.'
          : 'Paste the setup token that your provider made for you.'
      }
      submitLabel={connection ? 'Link again' : 'Connect'}
      onSubmit={submit}
      pending={save.isPending}
      errors={
        save.error ? [`${asSentence(save.error.message)} Paste the token again to retry.`] : []
      }
    >
      <FormFields locked={save.isPending}>
        <Field label="Setup token" hint={hints[provider]} error={problem}>
          {(props) => (
            <Input
              {...props}
              ref={field}
              type="password"
              aria-required
              onChange={() => setProblem(undefined)}
              autoComplete="off"
              spellCheck={false}
            />
          )}
        </Field>
      </FormFields>
      <p className="text-muted-foreground">
        Never enter your bank password here. You sign in to your bank at the provider, and Open Fin
        neither sees nor stores it.
      </p>
      <p className="text-muted-foreground">
        The access it gives is kept as plain text in Open Fin’s database file, so anyone who can
        read that file, or a backup of it, can read the bank data that the provider gives. Deleting
        the connection removes it from the file.
      </p>
    </FormDialog>
  );
}
