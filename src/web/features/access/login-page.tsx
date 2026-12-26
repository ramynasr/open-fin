import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect } from 'react';
import { useForm } from 'react-hook-form';
import { waitText } from '@/shared/access';
import { Field } from '@/web/components/field';
import { FinMark } from '@/web/components/fin-mark';
import { Button } from '@/web/components/ui/button';
import { ApiError } from '@/web/lib/api';
import { pollInterval } from '@/web/lib/data-version';
import { preferencesQuery } from '@/web/lib/preferences';
import { signedIn } from '@/web/lib/sign-in';
import { showTheme } from '@/web/lib/theme';
import { useOnePress } from '@/web/lib/use-one-press';
import { accessQuery, signIn, usePasswordMutation } from './api';
import { NameForPasswordManager, PasswordInput } from './password-input';
import { useWait, waitAfter } from './use-wait';

/** Takes the place of the whole app until the password is entered. */
export function LoginPage() {
  const client = useQueryClient();
  // Someone may have signed in from another tab, or taken the password away.
  const { data } = useQuery({
    ...accessQuery,
    refetchInterval: pollInterval,
    refetchOnWindowFocus: 'always',
  });
  const { register, handleSubmit, setFocus, formState } = useForm({
    defaultValues: { password: '' },
  });
  const { mutateAsync, error } = usePasswordMutation(signIn);
  // Until the app is there, and not only until the password is found to be right.
  const isPending = formState.isSubmitting;
  const { press } = useOnePress();
  const { left, isWaiting, start } = useWait();
  const enter = useCallback(() => enterApp(client), [client]);

  // Nobody is told here which theme was chosen, so it is that of the device.
  useLayoutEffect(showTheme, []);
  const isIn = data?.signedIn === true;
  useEffect(() => {
    if (isIn) void enter();
  }, [isIn, enter]);
  useEffect(() => setFocus('password'), [setFocus]);

  const submit = handleSubmit(async ({ password }) => {
    start(0);
    try {
      await mutateAsync(password);
      await enter();
    } catch (refused) {
      // Said at the field.
      start(waitAfter(refused));
      setFocus('password', { shouldSelect: true });
    }
  });

  // The button counts down. An alert that changed each second would be read out each time.
  const isWrong = error instanceof ApiError && error.code === 'wrong_password';
  const reason =
    isWaiting &&
    `${isWrong ? 'That is not the password. There were' : 'There were'} too many wrong ones, so you have to wait.`;

  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <title>Sign in – Open Fin</title>
      <form
        className="w-full max-w-sm space-y-5 rounded-xl border bg-card p-5 sm:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!isPending && !isWaiting) press(() => submit(event));
        }}
      >
        <div className="flex items-center gap-2.5">
          <FinMark className="size-6 text-primary" />
          <h1 className="text-2xl leading-tight">Open Fin</h1>
        </div>
        <NameForPasswordManager />
        <Field
          label="Password"
          error={formState.errors.password?.message ?? (left === null ? error?.message : reason)}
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
        <div className="space-y-2">
          <Button
            type="submit"
            className="w-full data-disabled:opacity-70"
            disabled={isPending || isWaiting}
            focusableWhenDisabled
          >
            {isPending
              ? 'Signing in…'
              : isWaiting
                ? `Try again in ${waitText(left ?? 0)}`
                : 'Sign in'}
          </Button>
          <p role="status" className="text-center text-xs text-muted-foreground">
            {left === 0 && 'You can try again now.'}
          </p>
        </div>
      </form>
    </main>
  );
}

/** How long signing in waits for the preferences. */
const longestWait = 3000;

async function enterApp(client: QueryClient) {
  // The app is there at once then, and in the theme that was chosen. It asks again when this fails.
  await Promise.race([
    client.prefetchQuery({ ...preferencesQuery, retry: false }),
    new Promise((resolve) => setTimeout(resolve, longestWait)),
  ]);
  signedIn();
}
