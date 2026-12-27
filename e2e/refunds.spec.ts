import type { Page } from '@playwright/test';
import { addDays, daysInRange, periodOf, today } from '../src/shared/dates';
import type { Refund, RefundCredit, RefundList } from '../src/shared/refunds';
import { expect, test } from './test';

const dateText = new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' });
const formatDate = (date: string) => dateText.format(new Date(date));

const section = (page: Page) => page.getByRole('region', { name: 'Canadian dollars', exact: true });
const rows = (page: Page) =>
  section(page)
    .getByRole('grid', { name: /^What is known to come/ })
    .locator('tr[data-row]');
/** What the account ends with, in cents. What a card owes is below zero. */
async function closing(page: Page) {
  const text = await section(page).getByRole('figure').locator('tbody tr').last().textContent();
  const [, sign, digits] = text?.match(/([-−]?)\$([\d,]+\.\d\d)/) ?? [];
  if (!digits) throw new Error(`No amount in "${text}"`);
  return Number(digits.replace(/[,.]/g, '')) * (sign ? -1 : 1);
}

test('an expected refund is in the projection until its credit is linked', async ({
  page,
  freshApp,
}) => {
  const api = `${freshApp.url}/api/refunds`;
  const send = async <T>(path: string, data: object) => {
    const answer = await page.request.post(api + path, {
      headers: { origin: freshApp.url },
      data,
    });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (await answer.json()) as T;
  };
  const get = async <T>(path = '') => (await (await page.request.get(api + path)).json()) as T;

  // The demo data has a credit that fits one of its own refunds, and nothing is linked to it.
  const { refunds } = await get<RefundList>();
  let credit: RefundCredit | undefined;
  for (const { id, status, payeeName, amount } of refunds) {
    if (status === 'received') continue;
    const [best] = await get<RefundCredit[]>(`/${id}/suggestions`);
    if (best?.payeeName === payeeName && best.amount === amount) credit = best;
  }
  if (!credit?.payeeName) throw new Error('The demo data has no credit that fits a refund');
  const { payeeName, amount, accountId } = credit;

  const calendar = `${freshApp.url}/calendar?account=${accountId}`;
  await page.goto(calendar);
  await expect(section(page)).toBeVisible();
  const before = await closing(page);

  const expectedDate = addDays(today(), 3);
  const refund = await send<Refund>('', { payeeName, amount, accountId, expectedDate });
  await page.goto(calendar);
  const row = rows(page)
    .filter({ hasText: payeeName })
    .filter({ hasText: formatDate(expectedDate) });
  // A row on a phone has no room for what kind of thing it is. The day panel says it at any width.
  await expect(row).toBeVisible();
  expect(await closing(page)).toBe(before + amount);

  const month = `${freshApp.url}/api/calendar/month?month=${periodOf(expectedDate, 'month')}`;
  expect(await (await page.request.get(month)).text()).toContain(refund.id);
  await row.click();
  await expect(page.getByRole('dialog', { name: formatDate(expectedDate) })).toContainText(
    `Expected refund · Travel Card`,
  );

  // It is not looked for among the suggestions again: on some days the latest one in the demo data is
  // more than 90 days before this refund.
  const received = await send<Refund>(`/${refund.id}/link`, {
    ...{ transactionId: credit.id, version: refund.version },
  });
  expect(received).toMatchObject({ status: 'received', credit: { id: credit.id } });
  await page.goto(calendar);
  await expect(section(page)).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(await closing(page)).toBe(before);
  expect(await (await page.request.get(month)).text()).not.toContain(refund.id);
});

test('a refund is entered, found again in the calendar, and linked by the owner', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/calendar`);
  await page.getByRole('link', { name: 'Expected refunds' }).click();
  const list = page.getByRole('grid', { name: 'Expected refunds' });
  await expect(list).toContainText('Copper Parsnip Electronics');
  // Seeded as 8 days late, which is one more once midnight has passed.
  const { refunds } = (await (
    await page.request.get(`${freshApp.url}/api/refunds`)
  ).json()) as RefundList;
  const late = refunds.find(({ payeeName }) => payeeName === 'Copper Parsnip Electronics');
  if (!late) throw new Error('The demo data has no refund that is late');
  const daysLate = daysInRange({ from: late.expectedDate, to: today() }) - 1;
  expect([8, 9]).toContain(daysLate);
  await expect(list).toContainText(`${daysLate} days late`);

  await page.getByRole('button', { name: 'Add refund' }).click();
  const form = page.getByRole('dialog', { name: 'Add a refund' });
  await form.getByLabel('From').fill('Copper Parsnip Electronics');
  await page.keyboard.press('Tab');
  await form.getByRole('combobox', { name: /^Into: / }).press('Enter');
  await expect(page.getByRole('combobox', { name: 'Search: Into', exact: true })).toBeFocused();
  await page.keyboard.type('Travel Card');
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
  await form.getByLabel('Amount').fill('31.20');
  const day = addDays(today(), 4);
  await form.getByLabel('Expected on').fill(day);
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form).toBeHidden();
  const name = `Copper Parsnip Electronics, ${formatDate(day)}`;
  await expect(list.getByRole('row').filter({ hasText: '$31.20' })).toBeVisible();

  // No credit is linked before the owner says which.
  await page.getByRole('button', { name: `Link the transaction of ${name}` }).click();
  const link = page.getByRole('dialog', {
    name: 'Link the refund from Copper Parsnip Electronics',
  });
  await expect(link.getByRole('button', { name: 'Link', exact: true })).toBeDisabled();
  await link.getByRole('searchbox').fill('walrus');
  await link.getByRole('radio').first().check({ force: true });
  await link.getByRole('button', { name: 'Link', exact: true }).click();
  await expect(link).toBeHidden();
  await expect(list).toBeFocused();
  await expect(page.getByRole('button', { name: `Link the transaction of ${name}` })).toHaveCount(
    0,
  );

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: `Link the transaction of ${name}` })).toBeVisible();
});

test('a payee nobody knows leaves the rest of the form in reach, and Escape to the form', async ({
  page,
}) => {
  await page.goto('/calendar/refunds');
  await page.getByRole('button', { name: 'Add refund' }).first().click();
  const form = page.getByRole('dialog', { name: 'Add a refund' });
  const from = form.getByRole('combobox', { name: 'From' });
  await from.pressSequentially('zz nobody');
  await expect(from).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  // By role, which leaves out what is hidden from a screen reader.
  await expect(form.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(form.getByRole('textbox', { name: /^Amount/ })).toBeVisible();
  await page.keyboard.press('Escape');
  const question = page.getByRole('alertdialog', { name: 'Discard your changes?' });
  await expect(question, 'after one press').toBeVisible();
  await question.getByRole('button', { name: 'Discard changes' }).press('Enter');
  await expect(form).toHaveCount(0);
});
