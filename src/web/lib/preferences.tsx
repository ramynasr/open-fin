import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { toast } from 'sonner';
import type { PreferencesUpdate } from '@/shared/data';
import { type Currency, defaultCurrency } from '@/shared/money';
import { PrivacyProvider, useAmountsHidden } from '@/web/components/money';
import { WeekStartProvider } from '@/web/components/ui/calendar';
import { api, send } from './api';
import { featureQuery } from './invalidation';
import { loadPreferences } from './load-preferences';
import { setTheme } from './theme';

export const preferencesQuery = featureQuery({
  queryKey: ['data', 'preferences'],
  dependsOn: [],
  queryFn: loadPreferences,
});

const CurrencyContext = createContext<Currency>(defaultCurrency);
/** The currency of a new account, and of an amount until its account is known. */
export const useDefaultCurrency = () => useContext(CurrencyContext);

/**
 * Puts the preferences to work for everything under it. Until they are known, and also when they
 * cannot be read, amounts are hidden: someone may be looking.
 */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery(preferencesQuery);
  const isHiddenAnyway = useAmountsHidden();
  const theme = data?.theme;
  useEffect(() => {
    if (theme) setTheme(theme);
  }, [theme]);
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
    // One after another, so that the last press counts.
    scope: { id: 'preferences' },
    mutationFn: (json: PreferencesUpdate) => send(api.data.preferences.$patch({ json })),
    async onMutate(changes) {
      if (changes.theme) setTheme(changes.theme);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, (old) => old && { ...old, ...changes });
    },
    onSuccess(saved, changes) {
      client.setQueryData(queryKey, saved);
      // It decides the order in most answers with figures.
      if (changes.currency) void client.invalidateQueries();
    },
    onError(error) {
      toast.error(`Your choice was not saved. ${error.message}`);
      void client.invalidateQueries({ queryKey });
    },
  });
}
