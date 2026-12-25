import { integer, text } from 'drizzle-orm/sqlite-core';
import { newId } from '../../shared/ids.ts';
import { colourNames } from '../../shared/lists.ts';
import { currencies, defaultCurrency } from '../../shared/money.ts';

/**
 * Column kinds every table shares. Column names are the snake_case form of the property name,
 * filled in by the `casing` option in client.ts and drizzle.config.ts.
 */
const now = () => new Date().toISOString();

export const id = () => text().primaryKey().$defaultFn(newId);
/** Integer minor units; negative is money out. */
export const money = () => integer();
/** `YYYY-MM-DD`. */
export const date = () => text();
/** `YYYY-MM`. */
export const month = () => text();
/** ISO-8601 in UTC. */
export const timestamp = () => text();
export const flag = (initial: boolean) => integer({ mode: 'boolean' }).notNull().default(initial);
export const position = () => integer().notNull().default(0);
export const currency = () => text({ enum: currencies }).notNull().default(defaultCurrency);
export const json = <T>() => text({ mode: 'json' }).$type<T>();

export const createdAt = () => timestamp().notNull().$defaultFn(now);
export const timestamps = () => ({
  createdAt: createdAt(),
  updatedAt: timestamp().notNull().$defaultFn(now).$onUpdateFn(now),
});

/** Fill both in with `named` from src/shared/names.ts. The key is what must be unique. */
export const nameColumns = () => ({ name: text().notNull(), nameKey: text().notNull() });

export const colour = () => text({ enum: colourNames });
