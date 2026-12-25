import { createHash } from 'node:crypto';

/**
 * Stands for what a form showed. A change sends it back, and is refused with a 409 when the record says
 * something else by now. It is made from the contents, so that two changes in one millisecond do not
 * look the same.
 */
export const versionOf = (contents: unknown[]): string =>
  createHash('sha256').update(JSON.stringify(contents)).digest('base64url').slice(0, 20);
