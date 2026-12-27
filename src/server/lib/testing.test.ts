import { expect, it } from 'vitest';
import { closeDatabase } from '../../db/client.ts';
import { accounts } from '../../db/schema/index.ts';
import { addAccount, createTestDb } from './testing.ts';

it('keeps the migrated template empty and configures every copy independently', () => {
  const first = createTestDb();
  addAccount(first);
  first.$client.pragma('foreign_keys = OFF');
  closeDatabase(first);

  const second = createTestDb();
  addAccount(second);
  const third = createTestDb();
  try {
    expect(third.select().from(accounts).all()).toEqual([]);
    expect(second.select().from(accounts).all()).toHaveLength(1);
    for (const { $client } of [second, third]) {
      expect($client.pragma('foreign_keys', { simple: true })).toBe(1);
      expect($client.pragma('secure_delete', { simple: true })).toBe(1);
      expect($client.prepare("select fold('ABC'), fold_name('ABC')").raw().get()).toEqual([
        'abc',
        'abc',
      ]);
    }
  } finally {
    closeDatabase(second);
    closeDatabase(third);
  }
});
