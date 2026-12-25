import { Hono } from 'hono';
import { hc } from 'hono/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Db } from '../../db/client.ts';
import { attachments } from '../../db/schema/index.ts';
import { filterQuery, filterToParams, toLedgerFilter } from '../../shared/filters.ts';
import { handleError } from './errors.ts';
import { ledgerLines } from './ledger.ts';
import {
  addAccount,
  addCategory,
  addPayee,
  addTag,
  addTransaction,
  createTestDb,
} from './testing.ts';
import { validate } from './validate.ts';

// What an endpoint does with the filter of a page: from the text of the URL to the lines found.
let db: Db;
const app = new Hono().get(
  '/lines',
  validate(
    'query',
    z.object({ sort: z.union([z.string(), z.array(z.string())]).optional() }).and(filterQuery),
  ),
  (c) => {
    const { sort: _, ...filter } = c.req.valid('query');
    const lines = ledgerLines(db, toLedgerFilter(filter, 'all', '2026-05-17'));
    return c.json(lines.map(({ notes }) => notes ?? ''));
  },
);
app.onError(handleError);

/** Ids by name, to write the URLs below with. */
const ids: Record<string, string> = {};

beforeAll(() => {
  db = createTestDb();
  const keep = (name: string, { id }: { id: string }) => {
    ids[name] = id;
    return id;
  };
  const everyday = keep('everyday', addAccount(db));
  const card = keep('card', addAccount(db, { name: 'Card', type: 'credit_card' }));
  const food = keep('food', addCategory(db, 'Food'));
  const snacks = keep('snacks', addCategory(db, 'Snacks', { parentId: food }));
  const sweets = keep('sweets', addCategory(db, 'Sweets', { parentId: snacks }));
  const car = keep('car', addCategory(db, 'Car'));
  const transfer = keep('transfer', addCategory(db, 'Transfer', { kind: 'transfer' }));
  const trip = keep('trip', addTag(db, 'Trip'));
  const gift = keep('gift', addTag(db, 'Gift'));
  const bakery = keep('bakery', addPayee(db, 'Café Étoile'));

  const add = (notes: string, values: Partial<Parameters<typeof addTransaction>[1]>) =>
    addTransaction(db, { accountId: everyday, amount: -1000, notes, ...values });
  add('bread', {
    date: '2025-12-31',
    categoryId: food,
    payeeId: bakery,
    amount: -500,
    tagIds: [gift],
  });
  add('toffee', { date: '2026-01-10', categoryId: sweets, tagIds: [trip], amount: -2500 });
  add('fuel', { date: '2026-04-30', categoryId: car, accountId: card, amount: -6000, flag: 'red' });
  add('refund', { date: '2026-05-17', amount: 1000, status: 'pending' });
  add('payment', { date: '2026-05-18', categoryId: transfer, accountId: card, amount: -700 });
  const parcel = { date: '2026-05-20', categoryId: food, amount: -1500, reviewed: true };
  const { id: transactionId } = add('parcel', parcel);
  const file = { transactionId, fileName: 'receipt.pdf', mimeType: 'application/pdf', size: 1 };
  db.insert(attachments)
    .values({ ...file, storageKey: 'a' })
    .run();
});

describe('the lines found for a URL', () => {
  const all = ['bread', 'toffee', 'fuel', 'refund', 'payment', 'parcel'];
  const but = (...left: string[]) => all.filter((name) => !left.includes(name));

  it.each<[url: string, lines: string[]]>([
    ['', all],
    ['sort=date&sort=amount', all],
    ['account={card}', ['fuel', 'payment']],
    ['account=not.{card}', but('fuel', 'payment')],
    // A category stands for all under it, however deep.
    ['category={food}', ['bread', 'toffee', 'parcel']],
    ['category={snacks}', ['toffee']],
    ['category=own_{food}', ['bread', 'parcel']],
    ['category=own_{snacks}', []],
    ['category={snacks}.own_{food}.none', ['bread', 'toffee', 'refund', 'parcel']],
    ['category=not.own_{food}', but('bread', 'parcel')],
    ['category={food}.not.{snacks}', ['bread', 'parcel']],
    ['category={food}.not.own_{food}', ['toffee']],
    ['category={car}.none.not.{food}', ['fuel', 'refund']],
    ['tag={gift}.{trip}.not.{trip}', ['bread']],
    ['account={everyday}.{card}.not.{card}&payee={bakery}.none.not.none', ['bread']],
    ['category={car}.{sweets}', ['toffee', 'fuel']],
    ['category=not.{food}', ['fuel', 'refund', 'payment']],
    ['category=not.{food}.none', ['fuel', 'payment']],
    ['category=none', ['refund']],
    ['category=not.none', but('refund')],
    ['category={car}.none', ['fuel', 'refund']],
    ['tag=none', but('bread', 'toffee')],
    ['tag=not.none', ['bread', 'toffee']],
    ['tag={gift}', ['bread']],
    ['tag={gift}.none', but('toffee')],
    ['tag=not.{gift}.none', ['toffee']],
    ['tag=not.{trip}', but('toffee')],
    ['payee={bakery}', ['bread']],
    // Lines without a payee are not of this payee either.
    ['payee=not.{bakery}', but('bread')],
    ['payee=none', but('bread')],
    ['payee={bakery}.none', all],
    ['payee=not.none', ['bread']],
    ['amount=1500..', ['toffee', 'fuel', 'parcel']],
    ['amount=..1000', ['bread', 'refund', 'payment']],
    ['amount=1000..1500', ['refund', 'parcel']],
    ['date=2026-01-10..2026-04-30', ['toffee', 'fuel']],
    ['date=2026-04-30..', ['fuel', 'refund']],
    ['date=last-1-month', ['fuel']],
    ['date=last-1-quarter', ['toffee']],
    ['date=recent-1-month', ['refund']],
    ['date=all', but('payment', 'parcel')],
    ['q=etoile', ['bread']],
    ['q=%20TOFF%20', ['toffee']],
    ['q=', all],
    ['q=%20&tag=none', but('bread', 'toffee')],
    ['status=pending', ['refund']],
    ['status=cleared', but('refund')],
    ['reviewed=yes', ['parcel']],
    ['reviewed=no', but('parcel')],
    ['flagged=yes', ['fuel']],
    ['flagged=no', but('fuel')],
    ['files=yes', ['parcel']],
    ['files=no', but('parcel')],
    ['kind=income', ['refund']],
    ['kind=transfer', ['payment']],
    ['kind=income.transfer', ['refund', 'payment']],
    ['counts=expense', ['bread', 'toffee', 'fuel', 'parcel']],
    ['counts=income', ['refund']],
    ['direction=in', ['refund']],
    ['direction=out', but('refund')],
    ['direction=in&counts=expense', []],
    ['reports=yes', but('payment')],
    ['reports=no', ['payment']],
    ['category={food}&amount=1000..&date=recent-6-month', ['toffee']],
  ])('%s', async (url, lines) => {
    const response = await app.request(
      `/lines?${url.replaceAll(/\{(\w+)\}/g, (_, name) => ids[name] ?? name)}`,
    );
    expect(await response.json()).toEqual(lines);
  });

  it.each(['category=', 'category=everything', 'amount=5', 'tag=none&tag=none'])(
    'are none for %s, which is refused',
    async (url) => {
      expect((await app.request(`/lines?${url}`)).status).toBe(400);
    },
  );

  it('are the same for a request made with the typed client', async () => {
    const client = hc<typeof app>('http://localhost', {
      fetch: (input: string | URL | Request, init?: RequestInit) => app.request(input, init),
    });
    const query = {
      sort: ['date', 'amount'],
      ...filterToParams({ text: '  ', uncategorised: true }),
    };
    expect(await (await client.lines.$get({ query })).json()).toEqual(['refund']);
  });
});
