import { useMutation } from '@tanstack/react-query';
import type { z } from 'zod';
import type { passwordChange } from '@/shared/access';
import { api, send } from '@/web/lib/api';
import { featureQuery } from '@/web/lib/invalidation';

export const accessQuery = featureQuery({
  queryKey: ['access'],
  dependsOn: [],
  queryFn: () => send(api.access.$get()),
});

export const signIn = (password: string) => send(api.access.login.$post({ json: { password } }));
export const signOut = () => send(api.access.logout.$post());
export const changePassword = (json: z.infer<typeof passwordChange>) =>
  send(api.access.password.$put({ json }));
export const removePassword = (current: string) =>
  send(api.access.password.remove.$post({ json: { current } }));

/** A mutation that is not remembered once it is done, as it was given a password. */
export const usePasswordMutation = <Values>(mutationFn: (values: Values) => Promise<unknown>) =>
  useMutation({ mutationFn, gcTime: 0 });
