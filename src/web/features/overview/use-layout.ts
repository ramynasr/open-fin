import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { arrange, type PlacedCard } from '@/shared/overview';
import { api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';

const layoutQuery = featureQuery({
  queryKey: ['overview', 'layout'],
  dependsOn: [],
  queryFn: () => send(api.overview.layout.$get()),
});

/**
 * Every known card in the owner's order. `place` shows another arrangement at once and `save` stores
 * the one on screen. Until it is stored it goes over whatever arrives, so that nothing moves back
 * during a drag.
 */
export function useLayout(known: readonly string[]) {
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery(layoutQuery);
  const [draft, setDraft] = useState<PlacedCard[] | null>(null);
  const stored = draft ?? data?.cards;
  const cards = useMemo(() => stored && arrange(known, stored), [known, stored]);
  const latest = useRef({ cards, draft });
  latest.current = { cards, draft };

  const { mutate } = useMutation({
    // One after another, so that the last arrangement sent is the one that stays.
    scope: { id: 'overview.layout' },
    mutationFn: (cards: PlacedCard[]) => send(api.overview.layout.$put({ json: { cards } })),
    onSuccess: (_, cards) => client.setQueryData(layoutQuery.queryKey, { cards }),
    onError: (error) => toast.error(error.message),
    onSettled: (_data, _error, cards) => {
      // A newer one stays.
      setDraft((current) => (current === cards ? null : current));
      void invalidate(client, 'overview');
    },
  });
  function store(cards: PlacedCard[]) {
    setDraft(cards);
    mutate(cards);
  }

  return {
    /** Undefined until the layout is known. */
    cards,
    isError,
    retry: () => void refetch(),
    place: setDraft,
    store,
    save: () => latest.current.cards && store(latest.current.cards),
    /** Returns what puts the cards back as they are now. */
    hold() {
      const before = latest.current.draft;
      // One still on its way is sent once more, which also ends it being held here.
      return () => (before ? store(before) : setDraft(null));
    },
  };
}
export type Layout = ReturnType<typeof useLayout>;
