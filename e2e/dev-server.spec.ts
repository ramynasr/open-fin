import { resolve } from 'node:path';
import { expect, test } from './test';

test('the database file cannot be downloaded', async ({ request }) => {
  const response = await request.get(`/@fs${resolve('data/e2e.db')}`);
  expect(response.status()).toBe(403);
});
