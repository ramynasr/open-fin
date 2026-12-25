import type { Db } from '../../../db/client.ts';
import { accounts } from '../../../db/schema/index.ts';

export const accountNames = (db: Db): Map<string, string> =>
  new Map(
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .all()
      .map(({ id, name }) => [id, name]),
  );
