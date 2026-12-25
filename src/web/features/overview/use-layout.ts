import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { arrange, type OverviewLayout, type PlacedCard } from '@/shared/overview';
import { ApiError, api, send } from '@/web/lib/api';
import { featureQuery, invalidate } from '@/web/lib/invalidation';
import { useIsLate } from '@/web/lib/use-is-late';

const layoutQuery = featureQuery({
  queryKey: ['overview', 'layout'],
  dependsOn: [],
  queryFn: () => send(api.overview.layout.$get()),
});
const saveKey = ['overview', 'layout', 'save'];
const failureToast = 'overview-layout';

/** Changes made one on top of the other, each of which is saved over the one before. */
interface Chain {
  /** What the server has, as far as these changes know. */
  version: string;
  /** Set once another tab was faster. None of the changes that follow can be saved then. */
  refusal?: ApiError;
}
/** An arrangement that the server does not have yet. */
interface Draft {
  cards: PlacedCard[];
  chain: Chain;
}

/**
 * Every known card in the owner's order. `place` shows another arrangement at once and `save` stores
 * the one on screen. Until it is stored it goes over whatever arrives, so that nothing moves back
 * during a drag.
 */
export function useLayout(known: readonly string[]) {
  const client = useQueryClient();
  const { data, isError, failureCount, refetch } = useQuery(layoutQuery);
  const isLate = useIsLate(data === undefined);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [outcome, setOutcome] = useState<'saved' | 'failed' | null>(null);
  // Also those from before the page was left and opened again.
  const saving = useMutationState({
    filters: { mutationKey: saveKey, status: 'pending' },
    select: ({ state }) => state.variables as Draft,
  });

  // Once the page has begun to show the default order, it stays until there is another.
  const [isGivenUp, setIsGivenUp] = useState(false);
  const isUnread = data === undefined && (isGivenUp || isLate || isError || failureCount > 0);
  if (isUnread && !isGivenUp) setIsGivenUp(true);

  const current = draft ?? saving.at(-1);
  const stored = current?.cards ?? data?.cards ?? (isUnread ? [] : undefined);
  const cards = useMemo(() => stored && arrange(known, stored), [known, stored]);
  const latest = useRef({ draft, current, data });
  latest.current = { draft, current, data };

  const { mutate } = useMutation({
    mutationKey: saveKey,
    // One after another, so that each is saved over the version the one before it made.
    scope: { id: 'overview.layout' },
    mutationFn: ({ cards, chain }: Draft) => {
      if (chain.refusal) throw chain.refusal;
      return send(api.overview.layout.$put({ json: { cards, version: chain.version } }));
    },
    onSuccess: async (layout, { chain }) => {
      chain.version = layout.version;
      // One that was asked for before this was stored would bring the old order back.
      await client.cancelQueries(layoutQuery);
      client.setQueryData(layoutQuery.queryKey, layout);
      setOutcome('saved');
      // What failed before was part of this one too.
      toast.dismiss(failureToast);
    },
    onError: async (error, { chain }) => {
      if (error instanceof ApiError && error.code === 'layout_changed') {
        chain.refusal = error;
        await client.cancelQueries(layoutQuery);
        client.setQueryData(layoutQuery.queryKey, error.details as OverviewLayout);
        setDraft((current) => (current?.chain === chain ? null : current));
      } else void invalidate(client, 'overview');
      setOutcome('failed');
      toast.error(error.message, { id: failureToast });
    },
    // A newer one stays.
    onSettled: (_data, _error, saved) =>
      setDraft((current) => (current === saved ? null : current)),
  });

  function draftOf(cards: PlacedCard[]): Draft | null {
    const { current, data } = latest.current;
    const chain = current?.chain ?? (data && { version: data.version });
    return chain ? { cards, chain } : null;
  }
  function store(next: Draft | null) {
    if (!next) return;
    setDraft(next);
    setOutcome(null);
    mutate(next);
  }

  return {
    /** Undefined until the layout is known. The default order when it cannot be read. */
    cards,
    /** Whether `cards` is only the default order, because the owner's could not be read. */
    isUnread,
    /** Whether it is still being asked for. */
    isAsking: !isError,
    retry: () => void refetch(),
    /** What became of the last change. */
    status: saving.length > 0 ? ('saving' as const) : outcome,
    place: (cards: PlacedCard[]) => setDraft(draftOf(cards)),
    store: (cards: PlacedCard[]) => store(draftOf(cards)),
    /** Nothing is left to save when another tab was faster during a drag. */
    save: () => store(latest.current.draft),
    /** Shows again what was there before `place`: what is still being saved, or what is stored. */
    putBack: () => setDraft(null),
  };
}
export type Layout = ReturnType<typeof useLayout>;
