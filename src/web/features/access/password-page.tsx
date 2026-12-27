import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { type UseFormRegisterReturn, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { givenPassword, newPassword, passwordLength } from '@/shared/access';
import { Field } from '@/web/components/field';
import { FormDialog } from '@/web/components/form-dialog';
import { FormFields } from '@/web/components/form-fields';
import { PageShell } from '@/web/components/page-shell';
import { ErrorState, LoadingState } from '@/web/components/states';
import { Button } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { invalidate } from '@/web/lib/invalidation';
import { signedIn } from '@/web/lib/sign-in';
import { useOnePress } from '@/web/lib/use-one-press';
import { useKeptFocus } from '../accounts/use-kept-focus';
import {
  accessQuery,
  changePassword,
  removePassword,
  usePasswordMutation,
  useSignOut,
} from './api';
import { NameForPasswordManager, PasswordInput } from './password-input';

export function PasswordPage() {
  const { data, isError, error, refetch } = useQuery(accessQuery);
  const forms = useRef<HTMLDivElement>(null);
  // The button that was pressed goes with its form.
  const keepsFocus = useKeptFocus(
    [data?.hasPassword],
    () => forms.current?.querySelector('h2') ?? null,
  );
  return (
    <PageShell
      title="Password"
      description="One password for all of Open Fin. Set it if other people can reach this app over your network."
    >
      {data ? (
        <div ref={forms} {...keepsFocus} className="max-w-xl space-y-6">
          {/* Another key, so that nothing typed in one form shows up in the next. */}
          <PasswordForm key={String(data.hasPassword)} hasPassword={data.hasPassword} />
          {data.hasPassword && <SignedIn />}
          <p className="text-muted-foreground">
            A forgotten password can only be reset on the machine that Open Fin runs on. Your
            records are not encrypted with it: whoever can read the files on that machine can read
            them.
          </p>
        </div>
      ) : isError ? (
        <ErrorState
          title="This page could not load"
          description={error.message}
          onRetry={() => void refetch()}
        />
      ) : (
        <LoadingState label="Loading" />
      )}
    </PageShell>
  );
}

const newOnes = { next: newPassword, again: z.string() };
const areSame = ({ next, again }: { next: string; again: string }) => next === again;
const notSame = { path: ['again'], error: 'This is not the same password' };
const firstForm = z.object({ current: z.string(), ...newOnes }).refine(areSame, notSame);
const changeForm = z.object({ current: givenPassword, ...newOnes }).refine(areSame, notSame);
const empty = { current: '', next: '', again: '' };

const isWrong = (error: Error | null) =>
  error instanceof ApiError && ['wrong_password', 'too_many_attempts'].includes(error.code);

function PasswordForm({ hasPassword }: { hasPassword: boolean }) {
  const client = useQueryClient();
  const { register, handleSubmit, formState, reset } = useForm({
    defaultValues: empty,
    resolver: zodResolver(hasPassword ? changeForm : firstForm),
  });
  const { mutateAsync, error, isPending } = usePasswordMutation(changePassword);
  const { press } = useOnePress();
  const { errors } = formState;

  const submit = handleSubmit(async ({ current, next }) => {
    try {
      await mutateAsync({ next, ...(hasPassword && { current }) });
    } catch {
      // Shown in the form.
      return;
    }
    // Requests that were under way still had the cookie of before.
    signedIn();
    reset(empty);
    toast.success(
      hasPassword
        ? 'The password is changed, and every other browser is signed out'
        : 'Open Fin asks for this password from now on',
    );
    await invalidate(client, 'access');
  });

  const field = (
    label: string,
    kind: 'current' | 'new',
    registered: UseFormRegisterReturn,
    problem?: string,
    hint?: string,
  ) => (
    <Field label={label} error={problem} hint={hint}>
      {(control) => <PasswordInput kind={kind} {...registered} {...control} />}
    </Field>
  );
  return (
    <form
      className="space-y-4 rounded-xl border bg-card p-4 sm:p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isPending) press(() => submit(event));
      }}
    >
      <h2 tabIndex={-1} className="text-base outline-none focus-visible:underline">
        {hasPassword ? 'Change the password' : 'Set a password'}
      </h2>
      {window.isSecureContext === false && (
        <p className="rounded-lg border px-3 py-2">
          This page came over plain HTTP, so others on your network could read the password on its
          way. The README says how to use HTTPS.
        </p>
      )}
      {error && !isWrong(error) && (
        <p role="alert" className="text-destructive">
          {error.message}
        </p>
      )}
      <NameForPasswordManager />
      <FormFields locked={isPending}>
        {hasPassword &&
          field(
            'Current password',
            'current',
            register('current'),
            errors.current?.message ?? (isWrong(error) ? error?.message : undefined),
          )}
        {field(
          'New password',
          'new',
          register('next'),
          errors.next?.message,
          `At least ${passwordLength.min} characters. A few words in a row are easy to remember and hard to guess.`,
        )}
        {field('New password again', 'new', register('again'), errors.again?.message)}
      </FormFields>
      <Button type="submit" disabled={isPending} focusableWhenDisabled>
        {isPending ? 'Saving…' : hasPassword ? 'Change password' : 'Set password'}
      </Button>
    </form>
  );
}

function SignedIn() {
  const [asked, setAsked] = useState(0);
  const [isRemoving, setRemoving] = useState(false);
  const { signOut, isPending } = useSignOut();
  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-5">
      <h2 className="text-base">This browser is signed in</h2>
      <p className="text-muted-foreground">
        It stays so for 90 days at most, or until you sign out or do not use it for 30 days. To sign
        out a browser you no longer have, change the password.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={isPending} onClick={signOut}>
          Sign out
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            setAsked(asked + 1);
            setRemoving(true);
          }}
        >
          Turn off the password
        </Button>
      </div>
      <RemoveDialog key={asked} open={isRemoving} onOpenChange={setRemoving} />
    </section>
  );
}

const removeForm = z.object({ current: givenPassword });

function RemoveDialog(dialog: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const client = useQueryClient();
  const { register, handleSubmit, formState } = useForm({
    defaultValues: { current: '' },
    resolver: zodResolver(removeForm),
  });
  const { mutate, error, isPending } = usePasswordMutation(removePassword);
  return (
    <FormDialog
      {...dialog}
      title="Turn off the password?"
      description="Everyone who can reach Open Fin over your network can then see and change your records."
      size="sm"
      destructive
      submitLabel="Turn it off"
      pending={isPending}
      errors={error && !isWrong(error) ? [error.message] : []}
      onSubmit={handleSubmit(({ current }) =>
        mutate(current, {
          onSuccess() {
            dialog.onOpenChange(false);
            toast.success('Open Fin no longer asks for a password');
            void invalidate(client, 'access');
          },
        }),
      )}
    >
      <NameForPasswordManager />
      <Field
        label="Current password"
        error={formState.errors.current?.message ?? (isWrong(error) && error?.message)}
      >
        {(control) => <PasswordInput kind="current" {...register('current')} {...control} />}
      </Field>
    </FormDialog>
  );
}
