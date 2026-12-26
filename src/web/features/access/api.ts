import { useMutation } from '@tanstack/react-query';
import type { z } from 'zod';
import type { passwordChange } from '@/shared/access';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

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
export const signOut = () => send(api.access.logout.$post());
export const changePassword = (json: z.infer<typeof passwordChange>) =>
  send(api.access.password.$put({ json }));
export const removePassword = (current: string) =>
  send(api.access.password.remove.$post({ json: { current } }));

/** A mutation that is not remembered once it is done, as it was given a password. */
export const usePasswordMutation = <Values>(mutationFn: (values: Values) => Promise<unknown>) =>
  useMutation({ mutationFn, gcTime: 0 });
