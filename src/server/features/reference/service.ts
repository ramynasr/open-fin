import { and, count, eq, isNull } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, categories, payees, tags, transactions } from '../../../db/schema/index.ts';
import { accountKinds } from '../../../shared/lists.ts';
import type { CategoryRef, Reference } from '../../../shared/reference.ts';

const { compare } = new Intl.Collator('en-CA', { numeric: true });
const byName = (a: { name: string }, b: { name: string }) => compare(a.name, b.name);

export function readReference(db: Db, includeHidden: boolean): Reference {
  const isShown = (item: { hidden: boolean; closed?: boolean }) =>
    includeHidden || !(item.hidden || item.closed);
  return {
    accounts: readAccounts(db).filter(isShown),
    categories: readCategories(db).filter(isShown),
    tags: db
      .select({ id: tags.id, name: tags.name, colour: tags.colour })
      .from(tags)
      .all()
      .sort(byName),
    payees: readPayees(db),
  };
}

function readAccounts(db: Db): Reference['accounts'] {
  const { id, name, kind, type, currency, closedAt, hidden, sortOrder } = accounts;
  return db
    .select({ id, name, kind, type, currency, closedAt, hidden, sortOrder })
    .from(accounts)
    .all()
    .map(({ closedAt, ...account }) => ({ ...account, closed: closedAt !== null }))
    .sort(
      (a, b) =>
        accountKinds.indexOf(a.kind) - accountKinds.indexOf(b.kind) ||
        a.sortOrder - b.sortOrder ||
        byName(a, b),
    );
}

/** Depth first, with what a category takes from the ones above it filled in. */
export function readCategories(db: Db): CategoryRef[] {
  const { id, name, parentId, kind, colour, icon, hidden, systemKey, sortOrder } = categories;
  const rows = db
    .select({ id, name, parentId, kind, colour, icon, hidden, systemKey, sortOrder })
    .from(categories)
    .all()
    .sort((a, b) => a.sortOrder - b.sortOrder || byName(a, b))
    .map(({ sortOrder: _, ...row }) => row);
  const children = Map.groupBy(rows, (row) => row.parentId);
  const under = (parent: CategoryRef | null): CategoryRef[] =>
    (children.get(parent?.id ?? null) ?? []).flatMap((row) => {
      const category = {
        ...row,
        kind: parent?.kind ?? row.kind,
        colour: row.colour ?? parent?.colour ?? null,
        hidden: row.hidden || (parent?.hidden ?? false),
      };
      return [category, ...under(category)];
    });
  return under(null);
}

function readPayees(db: Db): Reference['payees'] {
  const { id, name, defaultCategoryId } = payees;
  return db
    .select({ id, name, defaultCategoryId, usageCount: count(transactions.id) })
    .from(payees)
    .leftJoin(
      transactions,
      and(
        eq(transactions.payeeId, id),
        isNull(transactions.parentId),
        isNull(transactions.deletedAt),
      ),
    )
    .groupBy(id)
    .all()
    .sort((a, b) => b.usageCount - a.usageCount || byName(a, b));
}
