import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { Field } from '@/web/components/field';
import { FinMark } from '@/web/components/fin-mark';
import { Button } from '@/web/components/ui/button';
import { pollInterval } from '@/web/lib/data-version';
import { signedIn } from '@/web/lib/sign-in';
import { useOnePress } from '@/web/lib/use-one-press';
import { accessQuery, signIn, usePasswordMutation } from './api';
import { NameForPasswordManager, PasswordInput } from './password-input';

/** Takes the place of the whole app until the password is entered. */
export function LoginPage() {
  // Someone may have signed in from another tab, or taken the password away.
  const { data } = useQuery({
    ...accessQuery,
    refetchInterval: pollInterval,
    refetchOnWindowFocus: 'always',
  });
  const { register, handleSubmit, setFocus, formState } = useForm({
    defaultValues: { password: '' },
  });
  const { mutateAsync, error, isPending } = usePasswordMutation(signIn);
  const { press } = useOnePress();

  const isIn = data?.signedIn === true;
  useEffect(() => {
    if (isIn) enter();
  }, [isIn]);
  useEffect(() => setFocus('password'), [setFocus]);

  const submit = handleSubmit(async ({ password }) => {
    try {
      await mutateAsync(password);
      enter();
    } catch {
      // Said at the field.
      setFocus('password', { shouldSelect: true });
    }
  });

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <title>Sign in – Open Fin</title>
      <form
        className="w-full max-w-sm space-y-5 rounded-xl border bg-card p-5 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isPending) press(() => submit(event));
        }}
      >
        <div className="flex items-center gap-2.5">
          <FinMark className="size-6 text-primary" />
          <h1 className="text-2xl leading-tight">Open Fin</h1>
        </div>
        <NameForPasswordManager />
        <Field
          label="Password"
          error={formState.errors.password?.message ?? error?.message}
          hint="Forgot it? It can be reset on the machine that Open Fin runs on. The README says how."
        >
          {(control) => (
            <PasswordInput
              kind="current"
              {...register('password', { required: 'Enter the password' })}
              {...control}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" disabled={isPending} focusableWhenDisabled>
          {isPending ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </main>
  );
}

function enter() {
  signedIn();
  // The field that had the focus is gone, and the keyboard would start at the top of the window.
  setTimeout(() => document.getElementById('content')?.focus());
}
