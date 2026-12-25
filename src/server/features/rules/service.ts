import { createHash } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.ts';
import { accounts, payees, rules, tags } from '../../../db/schema/index.ts';
import { foldName } from '../../../shared/names.ts';
import {
  cannotTakePayee,
  canTakePayee,
  doesSomething,
  goneRecords,
  type KnownRecords,
  mostRules,
  type RuleCreate,
  type RuleItem,
  type RuleMove,
  type RuleProblem,
  type RuleUpdate,
  readRule,
} from '../../../shared/rules.ts';
import { readCategoryTree } from '../../lib/category-tree.ts';
import { fail } from '../../lib/errors.ts';
import { payeeFinder } from '../imports/names.ts';

/** What rules may refer to, as it is now. */
export function readKnown(db: Db): KnownRecords {
  const idsOf = (table: typeof accounts | typeof tags) =>
    new Set(
      db
        .select({ id: table.id })
        .from(table)
        .all()
        .map(({ id }) => id),
    );
  const tree = [...readCategoryTree(db)];
  return {
    accountIds: idsOf(accounts),
    tagIds: idsOf(tags),
    categories: new Map(tree.map(([id, { kind }]) => [id, { isTransfer: kind === 'transfer' }])),
    payeeNamed: payeeNamer(db),
  };
}

/**
 * Finds a payee as an import does, so also by the name of one that was merged into it, and then by a
 * name with other accents. Reads the payees once, and only when a rule takes one from a text.
 */
function payeeNamer(db: Db): (name: string) => string {
  let find: ReturnType<typeof payeeFinder> | undefined;
  let byFolded = new Map<string, string>();
  return (name) => {
    if (!find) {
      find = payeeFinder(db);
      const all = db.select({ name: payees.name }).from(payees).orderBy(asc(payees.id)).all();
      byFolded = new Map(all.toReversed().map(({ name }) => [foldName(name), name]));
    }
    const known = find(name, null)?.name ?? byFolded.get(foldName(name));
    if (!known) byFolded.set(foldName(name), name);
    return known ?? name;
  };
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Every rule in its order. What it says is not checked yet, not even that it is JSON. */
export function readStored(db: Db) {
  const { conditions, actions, position, createdAt: _, updatedAt: __, ...columns } = rules;
  return db
    .select({
      ...{ id: columns.id, name: columns.name, enabled: columns.enabled },
      ...{ stopProcessing: columns.stopProcessing, applyToManual: columns.applyToManual },
      ...{ matchCount: columns.matchCount, lastMatchedAt: columns.lastMatchedAt },
      conditions: sql<string>`${conditions}`,
      actions: sql<string>`${actions}`,
    })
    .from(rules)
    .orderBy(asc(position), asc(columns.id))
    .all()
    .map((rule) => ({
      ...rule,
      conditions: parsed(rule.conditions),
      actions: parsed(rule.actions),
      version: versionOf([
        ...[rule.name, rule.stopProcessing, rule.applyToManual, rule.conditions, rule.actions],
      ]),
    }));
}

/** From the contents, so that two changes in one millisecond do not look the same. */
const versionOf = (contents: unknown[]) =>
  createHash('sha256').update(JSON.stringify(contents)).digest('base64url').slice(0, 20);

export function listRules(db: Db): RuleItem[] {
  const known = readKnown(db);
  return readStored(db).map((rule) => ({ ...rule, ...readRule(rule, known) }));
}

const findRule = (db: Db, id: string): RuleItem =>
  listRules(db).find((rule) => rule.id === id) ?? fail(404, 'No such rule');

/** Refuses a change that was made to a rule as it is no longer, which would undo what came since. */
function refuseOutdated(rule: RuleItem, version: string) {
  if (rule.version === version) return;
  fail(409, 'This rule was changed somewhere else in the meantime', { code: 'rule_changed' });
}

const complaints: Partial<Record<RuleProblem, string>> = {
  account_gone: 'One of the accounts no longer exists',
  category_gone: 'That category no longer exists',
  tag_gone: 'One of the tags no longer exists',
};

function checkRecords(db: Db, { conditions = {}, actions = {} }: Partial<RuleCreate>) {
  for (const code of goneRecords(conditions, actions, readKnown(db))) {
    fail(422, complaints[code] ?? 'The rule refers to something that is gone', { code });
  }
}

export function createRule(db: Db, { place, ...values }: RuleCreate): RuleItem {
  return db.transaction((tx) => {
    checkRecords(tx, values);
    if (tx.select({ id: rules.id }).from(rules).all().length >= mostRules) {
      fail(422, `There can be at most ${mostRules} rules. Put some of them together first.`, {
        code: 'too_many_rules',
      });
    }
    const edge =
      place === 'first'
        ? sql`(select coalesce(min(position), 0) - 1 from ${rules})`
        : sql`(select coalesce(max(position), 0) + 1 from ${rules})`;
    const { id } = tx
      .insert(rules)
      .values({ ...values, position: edge as unknown as number })
      .returning({ id: rules.id })
      .get();
    return findRule(tx, id);
  });
}

export function updateRule(db: Db, id: string, { version, ...changes }: RuleUpdate): RuleItem {
  return db.transaction((tx) => {
    const rule = findRule(tx, id);
    refuseOutdated(rule, version);
    const { conditions, actions, stopProcessing } = changes;
    // What is wrong with the part that stays is no reason to refuse, for example, turning it off.
    checkRecords(tx, { conditions, actions });
    if (actions || stopProcessing === false) {
      const next = { ...rule, ...changes };
      if (!next.stopProcessing && !doesSomething(next.actions ?? {})) {
        fail(422, 'Choose what the rule does', { code: 'no_action' });
      }
    }
    if (conditions || actions) {
      const next = { ...rule, ...changes };
      if (!canTakePayee(next.conditions ?? {}, next.actions ?? {})) {
        fail(422, cannotTakePayee, { code: 'payee_not_in_text' });
      }
    }
    if (Object.keys(changes).length > 0) {
      tx.update(rules).set(changes).where(eq(rules.id, id)).run();
    }
    return findRule(tx, id);
  });
}

/** What the rule changed stays as it is. */
export function deleteRule(db: Db, id: string) {
  const { changes } = db.delete(rules).where(eq(rules.id, id)).run();
  if (changes === 0) fail(404, 'No such rule');
}

/** Puts a rule right below another, or first. The others keep their order. */
export function moveRule(db: Db, id: string, { after, version }: RuleMove) {
  db.transaction((tx) => {
    refuseOutdated(findRule(tx, id), version);
    const { position } = rules;
    const all = tx
      .select({ id: rules.id, position })
      .from(rules)
      .orderBy(asc(position), asc(rules.id))
      .all();
    const moved = all.find((rule) => rule.id === id) ?? fail(404, 'No such rule');
    if (after === id) fail(422, 'A rule cannot come below itself');
    const others = all.filter((rule) => rule !== moved);
    const above = others.findIndex((rule) => rule.id === after);
    if (after !== null && above < 0) {
      fail(409, 'The rule above it was deleted in the meantime', { code: 'order_changed' });
    }
    others.splice(above + 1, 0, moved);
    others.forEach((rule, index) => {
      if (rule.position === index) return;
      tx.update(rules).set({ position: index }).where(eq(rules.id, rule.id)).run();
    });
  });
}
