import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Preferences, PreferencesUpdate } from '@/shared/data';
import { type Currency, defaultCurrency } from '@/shared/money';
import { PrivacyProvider, useAmountsHidden } from '@/web/components/money';
import { Opening } from '@/web/components/opening';
import { WeekStartProvider } from '@/web/components/ui/calendar';
import { api, send } from './api';
import { featureQuery } from './invalidation';
import { loadPreferences } from './load-preferences';
import { setTheme, showTheme } from './theme';

const savingKey = ['data', 'preferences', 'save'];

/**
 * What the server answered, with the choices over it that are still being saved. It can be from before
 * those, and amounts that were just hidden must not show again until it knows.
 */
function withUnsaved(client: QueryClient, answer: Preferences): Preferences {
  const saving = client.getMutationCache().findAll({ mutationKey: savingKey, status: 'pending' });
  return Object.assign({ ...answer }, ...saving.map(({ state }) => state.variables));
}

export const preferencesQuery = featureQuery({
  queryKey: ['data', 'preferences'],
  dependsOn: [],
  queryFn: async ({ client }) => withUnsaved(client, await loadPreferences()),
});

const CurrencyContext = createContext<Currency>(defaultCurrency);
/** The currency of a new account, and of an amount until its account is known. */
export const useDefaultCurrency = () => useContext(CurrencyContext);

/**
 * Puts the preferences to work for everything under it. Until they are known, and also when they
 * cannot be read, amounts are hidden: someone may be looking.
 *
 * With `waits`, nothing of the app is there before the first answer. Whoever is not signed in gets a 401
 * for it, and the login page.
 */
export function PreferencesProvider({ waits, children }: { waits: boolean; children: ReactNode }) {
  const { data, failureCount } = useQuery(preferencesQuery);
  // Once the app is there it stays, whatever comes of a later request.
  const [isOpen, setOpen] = useState(!waits);
  if (!isOpen && (data || failureCount > 0)) setOpen(true);
  const isHiddenAnyway = useAmountsHidden();
  const theme = data?.theme;
  // Before the paint, which would otherwise be in the theme of before.
  useLayoutEffect(() => {
    if (theme) setTheme(theme);
  }, [theme]);
  useLayoutEffect(() => {
    if (isOpen) showTheme();
  }, [isOpen]);
  if (!isOpen) return <Opening />;
  return (
    <WeekStartProvider value={data?.weekStart ?? 'sunday'}>
      <CurrencyContext value={data?.currency ?? defaultCurrency}>
        <PrivacyProvider hidden={isHiddenAnyway || (data?.hideAmounts ?? true)}>
          {children}
        </PrivacyProvider>
      </CurrencyContext>
    </WeekStartProvider>
  );
}

/** Changes preferences here at once, and on the server for every browser. */
export function useSavePreferences() {
  const client = useQueryClient();
  const { queryKey } = preferencesQuery;
  return useMutation({
    mutationKey: savingKey,
    // One after another, so that the last press counts.
    scope: { id: 'preferences' },
    mutationFn: (json: PreferencesUpdate) => send(api.data.preferences.$patch({ json })),
    async onMutate(changes) {
      if (changes.theme) setTheme(changes.theme);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, (old) => old && { ...old, ...changes });
    },
    async onSuccess(saved, changes) {
      // An answer that is still on its way can be from before this was saved.
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, withUnsaved(client, saved));
      // It decides the order in most answers with figures.
      if (changes.currency) void client.invalidateQueries();
    },
    onError(error) {
      toast.error(`Your choice was not saved. ${error.message}`);
      void client.invalidateQueries({ queryKey });
    },
  });
}
