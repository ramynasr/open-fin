import { z } from 'zod';
import { idSchema } from './ids.ts';
import { categoryKinds } from './lists.ts';
import { recordColour, recordName } from './records.ts';
import type { CategoryRef } from './reference.ts';

/** A category, one under it, and one under that. */
export const maxDepth = 3;

const look = { name: recordName, colour: recordColour, icon: z.string().max(60).nullable() };

export const categoryCreate = z
  .strictObject({
    ...look,
    colour: look.colour.optional(),
    icon: look.icon.optional(),
    parentId: idSchema.nullable(),
    /** Only at the top level. The others have the kind of the one they are under. */
    kind: z.enum(categoryKinds).optional(),
  })
  .refine(({ parentId, kind }) => (parentId === null) === (kind !== undefined), {
    message: 'Choose a kind for a category at the top level, and only there',
    path: ['kind'],
  });
export type CategoryCreate = z.infer<typeof categoryCreate>;

/** Send only what changes. */
export const categoryUpdate = z.strictObject({ ...look, hidden: z.boolean() }).partial();
export type CategoryUpdate = z.infer<typeof categoryUpdate>;

/** A new place in the tree: under `parentId`, in front of `beforeId` or else at the end. */
export const categoryPlace = z.strictObject({
  parentId: idSchema.nullable(),
  beforeId: idSchema.nullable(),
});
export type CategoryPlace = z.infer<typeof categoryPlace>;

export const categoryDelete = z.strictObject({
  /** What takes its place: another one, or null for none. */
  replacementId: idSchema.nullable().optional(),
  /** As in `recordDelete`. */
  inBin: z.int().min(0).default(0),
});
export type CategoryDelete = z.input<typeof categoryDelete>;
export const categoryMerge = z.strictObject({ toId: idSchema });

/** As in the reference data, which gives the colour and `hidden` that count. */
export interface CategoryItem extends CategoryRef {
  /** Null takes the colour of the one above. */
  ownColour: CategoryRef['colour'];
  /** Hidden by itself, and not only through one above it. */
  ownHidden: boolean;
  /** Transactions in it or in anything under it, as the register finds them. */
  transactionCount: number;
  /** What puts new transactions in it or in anything under it by itself. */
  filedBy: { rules: number; payees: number };
}

type Place = Pick<CategoryRef, 'id' | 'parentId' | 'kind'>;

/** The tree as the rules below need it. The server and the pages ask the same questions. */
export function treeOf<T extends Place>(categories: readonly T[]) {
  const byId = new Map(categories.map((category) => [category.id, category]));
  const childrenOf = Map.groupBy(categories, ({ parentId }) => parentId);
  const children = (id: string | null) => childrenOf.get(id) ?? [];
  /** The top level is 1. Null, the place above it, is 0. */
  const depth = (id: string | null): number =>
    id === null ? 0 : 1 + depth(byId.get(id)?.parentId ?? null);
  /** Levels from this one down, itself included. */
  const height = (id: string): number =>
    1 + Math.max(0, ...children(id).map((child) => height(child.id)));
  /** Whether it is `aboveId` or somewhere under it. */
  const isWithin = (id: string | null, aboveId: string): boolean =>
    id !== null && (id === aboveId || isWithin(byId.get(id)?.parentId ?? null, aboveId));
  /**
   * Why a category cannot `move` under another one, `merge` into it, or be deleted and leave its
   * records to it (`replace`). Null when it can.
   */
  const whyNot = (id: string, action: 'move' | 'merge' | 'replace', targetId: string) => {
    // What is under a deleted category moves up, so one of those can take its place.
    if (action === 'replace' ? targetId === id : isWithin(targetId, id)) return 'circular';
    if (byId.get(targetId)?.kind !== byId.get(id)?.kind) return 'other_kind';
    // A merge only brings what is under it along, and a deletion nothing.
    const levels = { move: height(id), merge: height(id) - 1, replace: 0 }[action];
    return depth(targetId) + levels > maxDepth ? 'too_deep' : null;
  };
  return { byId, children, depth, isWithin, whyNot };
}
