import { eq } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { tags } from '../../../db/schema/index.ts';
import { named } from '../../../shared/names.ts';
import type { AdjustedFilter, MergeRequest, Usage } from '../../../shared/records.ts';
import type { TagRef } from '../../../shared/reference.ts';
import type { TagCreate, TagItem, TagUpdate } from '../../../shared/tags.ts';
import { fail } from '../../lib/errors.ts';
import { refuseTakenName } from '../../lib/names.ts';
import { reassignTag } from '../../lib/reassign.ts';
import { countByTag, readUsage, refuseUntold } from '../../lib/usage.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });

const find = (db: Db, id: string) =>
  db.select().from(tags).where(eq(tags.id, id)).get() ?? fail(404, 'No such tag');

export function listTags(db: Db): TagItem[] {
  const counts = countByTag(db);
  return db
    .select({ id: tags.id, name: tags.name, colour: tags.colour })
    .from(tags)
    .all()
    .map((tag) => ({ ...tag, usageCount: counts.get(tag.id) ?? 0 }))
    .sort((a, b) => compare(a.name, b.name));
}

export function createTag(db: Db, { name, colour = null }: TagCreate): TagRef {
  refuseTakenName(db, tags, name);
  return db
    .insert(tags)
    .values({ ...named(name), colour })
    .returning({ id: tags.id, name: tags.name, colour: tags.colour })
    .get();
}

export function updateTag(db: Db, id: string, { name, ...changes }: TagUpdate) {
  const tag = find(db, id);
  // A form sends the name as it is too, which can be from when the space between words counted.
  const isOther = name !== undefined && name !== tag.name;
  if (isOther) refuseTakenName(db, tags, name, { self: tag });
  const updatedAt = new Date().toISOString();
  db.update(tags)
    .set({ ...changes, ...(isOther && named(name)), updatedAt })
    .where(eq(tags.id, id))
    .run();
}

export function readTagUsage(db: Db, id: string): Usage {
  find(db, id);
  return readUsage(db, 'tag', id);
}

/** Without `toId` the tags are deleted. Returns the ids for `emit('transactions.changed')`. */
export function replaceTags(
  db: Db,
  fromIds: MergeRequest['fromIds'],
  toId?: string,
  adjusted: AdjustedFilter[] = [],
): string[] {
  return db.transaction((tx) => {
    if (toId) find(tx, toId);
    const changed = fromIds.flatMap((id) => {
      find(tx, id);
      const ids = reassignTag(tx, id, toId ?? null, adjusted);
      tx.delete(tags).where(eq(tags.id, id)).run();
      return ids;
    });
    return [...new Set(changed)];
  });
}

/**
 * Deletes a tag, unless more transactions in the bin have it than the owner was told of: those come back
 * without it. Returns the ids as `replaceTags`.
 */
export function deleteTag(db: Db, id: string, toldInBin: number): string[] {
  return db.transaction((tx) => {
    refuseUntold('tag', find(tx, id), readUsage(tx, 'tag', id), toldInBin);
    return replaceTags(tx, [id]);
  });
}
