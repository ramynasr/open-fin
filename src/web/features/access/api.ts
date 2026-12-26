import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { z } from 'zod';
import type { passwordChange } from '@/shared/access';
import { ApiError, api, send } from '@/web/lib/api';
import { mayBeOld } from '@/web/lib/data-version';
import { featureQuery } from '@/web/lib/invalidation';
import { signedOut } from '@/web/lib/sign-in';
import { useOnePress } from '@/web/lib/use-one-press';

export const accessQuery = featureQuery({
  queryKey: ['access'],
  dependsOn: [],
  queryFn: () => send(api.access.$get()),
  // The password is not one of the records, so nothing tells that it changed elsewhere.
  refetchOnWindowFocus: true,
});

/** Signs in. Where no password is asked any more that is already so, and nothing went wrong. */
export async function signIn(password: string) {
  try {
    await send(api.access.login.$post({ json: { password } }));
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    const access = await send(api.access.$get()).catch(() => null);
    if (!access?.signedIn) throw error;
  }
}
export const changePassword = (json: z.infer<typeof passwordChange>) =>
  send(api.access.password.$put({ json }));
export const removePassword = (current: string) =>
  send(api.access.password.remove.$post({ json: { current } }));

/** A double press signs out once. */
export function useSignOut() {
  const { press } = useOnePress();
  const { mutate, isPending } = useMutation({
    mutationFn: () => send(api.access.logout.$post()),
    onSuccess: () => signedOut(),
    onError(error) {
      // The session had ended before, and the page asks for the password already.
      if (error instanceof ApiError && error.status === 401) return;
      toast.error(`You are still signed in. ${error.message}`);
    },
  });
  return { signOut: () => press(() => mutate()), isPending };
}

/** Whether there is a password, and so something to sign out of. For every page, so it asks seldom. */
export const useHasPassword = () =>
  useQuery({ ...accessQuery, refetchOnWindowFocus: mayBeOld }).data?.hasPassword === true;

/** A mutation that is not remembered once it is done, as it was given a password. */
export const usePasswordMutation = <Values>(mutationFn: (values: Values) => Promise<unknown>) =>
  useMutation({ mutationFn, gcTime: 0 });
