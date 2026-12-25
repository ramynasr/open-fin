import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import type { SyncConnection, SyncProviderId } from '@/shared/sync';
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
    const credential = field.current?.value ?? '';
    if (field.current) field.current.value = '';
    return credential;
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
      onSubmit={() => save.mutate()}
      pending={save.isPending}
      errors={save.error ? [`${save.error.message} Paste the token again to retry.`] : []}
    >
      <FormFields locked={save.isPending}>
        <Field label="Setup token" hint={hints[provider]}>
          {(props) => (
            <Input
              {...props}
              ref={field}
              type="password"
              required
              maxLength={4000}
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
