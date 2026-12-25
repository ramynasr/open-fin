import { z } from 'zod';

const card = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Expected the id of a card'),
  visible: z.boolean(),
});
/** A card in its place. The web app knows which ids there are; the server only stores them. */
export type PlacedCard = z.infer<typeof card>;

/** `GET /api/overview/layout`, and the answer to a change of it. */
export interface OverviewLayout {
  /** Names this arrangement. A change is made to a version, and refused once there is another. */
  version: string;
  cards: PlacedCard[];
}

/**
 * `PUT /api/overview/layout`: every card in its order. One that is left out goes back to its default
 * place, so an empty list puts everything back. Answers 409 with the code `layout_changed`, and the
 * layout there is as `details`, when `version` is no longer the one that is stored.
 */
export const overviewLayoutUpdate = z.strictObject({
  /** The one that was changed. */
  version: z.string(),
  cards: z
    .array(card)
    .max(100)
    .refine((cards) => new Set(cards.map(({ id }) => id)).size === cards.length, {
      message: 'A card is listed twice',
    }),
});
export type OverviewLayoutUpdate = z.infer<typeof overviewLayoutUpdate>;

/**
 * Every known card in the order the owner gave them. `known` holds the ids in their default order. A
 * stored id that is not among them is left out. A card the layout does not know is shown right after
 * the one it follows by default, or first.
 */
export function arrange(known: readonly string[], stored: readonly PlacedCard[]): PlacedCard[] {
  const placed = stored.filter(({ id }) => known.includes(id));
  known.forEach((id, index) => {
    if (placed.some((other) => other.id === id)) return;
    const before = placed.findIndex((other) => other.id === known[index - 1]);
    placed.splice(before + 1, 0, { id, visible: true });
  });
  return placed;
}
