import { eq, sql } from 'drizzle-orm';
import { previewRules } from '../../server/features/rules/run.ts';
import { createRule } from '../../server/features/rules/service.ts';
import { named } from '../../shared/names.ts';
import type { RuleActions, RuleConditions } from '../../shared/rules.ts';
import { categories, rules, type tags } from '../schema/index.ts';
import type { SeedContext } from './index.ts';

const bankText = (...groups: string[][]): RuleConditions => ({
  payee: { field: 'original', match: 'contains', groups },
});

/** Rules that fit how this household files its spending. They have not been run. */
export function seedRules({ db, today }: SeedContext) {
  const idIn = (table: typeof categories | typeof tags, name: string) => {
    const { nameKey } = named(name);
    const row = db
      .select({ id: table.id })
      .from(table)
      .where(sql`${table.nameKey} = ${nameKey}`)
      .get();
    if (!row) throw new Error(`The base data has no "${name}"`);
    return row.id;
  };
  const add = (name: string, conditions: RuleConditions, actions: RuleActions) => {
    const flags = { enabled: true, stopProcessing: false, applyToManual: false };
    const { id } = createRule(db, { name, conditions, actions, ...flags, place: 'last' });
    const { matched, samples } = previewRules(db, { ruleId: id, overwriteManual: false });
    const lastMatchedAt = `${samples[0]?.date ?? today}T12:00:00.000Z`;
    db.update(rules).set({ matchCount: matched, lastMatchedAt }).where(eq(rules.id, id)).run();
  };

  add('Coffee places', bankText(['cafe'], ['coffee'], ['espresso']), {
    categoryId: idIn(categories, 'Coffee and treats'),
  });
  add('', bankText(['gentle', 'grocer'], ['copper beet']), {
    categoryId: idIn(categories, 'Groceries'),
  });
  add(
    'Bus and train',
    {
      payee: { field: 'original', match: 'starts_with', groups: [['Teal Acorn Transit']] },
      amount: { direction: 'out', compare: { is: 'less', value: 1000 } },
    },
    { categoryId: idIn(categories, 'Transit'), reviewed: true },
  );
}
