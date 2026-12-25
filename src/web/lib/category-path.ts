import type { CategoryRef } from '@/shared/reference';

/** The categories above one, from the root down. */
export function categoriesAbove(
  { parentId }: CategoryRef,
  byId: ReadonlyMap<string, CategoryRef>,
): CategoryRef[] {
  const parent = byId.get(parentId ?? '');
  return parent ? [...categoriesAbove(parent, byId), parent] : [];
}
