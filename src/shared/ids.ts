import { v7 } from 'uuid';
import { z } from 'zod';

/** A new record id. Ids sort in the order they were made. */
export const newId = (): string => v7();

export const idSchema = z.uuid();
