import { expect, it } from 'vitest';
import { idSchema, newId } from './ids.ts';

it('makes valid ids that sort in the order they were made', () => {
  const ids = Array.from({ length: 500 }, newId);
  expect(ids.toSorted()).toEqual(ids);
  expect(new Set(ids).size).toBe(500);
  expect(idSchema.safeParse(ids[0]).success).toBe(true);
  expect(idSchema.safeParse('42').success).toBe(false);
});
