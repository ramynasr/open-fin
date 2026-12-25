import { z } from 'zod';
import { idSchema } from './ids.ts';
import {
  accountKinds,
  accountTypes,
  categoryKinds,
  colourNames,
  systemCategories,
} from './lists.ts';
import { currencySchema } from './money.ts';

/** `GET /api/reference`: the short lists behind every picker, in the order to show them. */
export const referenceQuery = z.object({
  /** Adds closed accounts, hidden accounts and hidden categories. */
  include: z.literal('hidden').optional(),
});

const record = { id: idSchema, name: z.string() };
const colour = z.enum(colourNames).nullable();

export const referenceSchema = z.object({
  accounts: z.array(
    z.object({
      ...record,
      kind: z.enum(accountKinds),
      type: z.enum(accountTypes),
      currency: currencySchema,
      closed: z.boolean(),
      hidden: z.boolean(),
      sortOrder: z.int(),
    }),
  ),
  /** The tree, depth first: a category follows its parent, before the parent's next sibling. */
  categories: z.array(
    z.object({
      ...record,
      parentId: idSchema.nullable(),
      /** The root's. */
      kind: z.enum(categoryKinds),
      /** Its own colour, or the nearest one above it. */
      colour,
      icon: z.string().nullable(),
      /** Also true when a category above it is hidden. */
      hidden: z.boolean(),
      systemKey: z.enum(systemCategories).nullable(),
    }),
  ),
  /** For a new account, and the first where there are several. */
  defaultCurrency: currencySchema,
  /** By name. */
  tags: z.array(z.object({ ...record, colour })),
  /** The most used ones first. */
  payees: z.array(
    z.object({
      ...record,
      /** Transactions with this payee; a split counts once. */
      usageCount: z.int(),
      defaultCategoryId: idSchema.nullable(),
    }),
  ),
});

export type Reference = z.infer<typeof referenceSchema>;
export type AccountRef = Reference['accounts'][number];
export type CategoryRef = Reference['categories'][number];
export type TagRef = Reference['tags'][number];
export type PayeeRef = Reference['payees'][number];
