import type { Page } from '@playwright/test';
import { closeDatabase, openDatabase } from '../src/db/client';
import { today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { addGroceries } from './groceries';
import { expect, test } from './test';

const box = (page: Page) => page.getByRole('combobox', { name: 'Search transactions' });
const rows = (page: Page) => page.locator('tr[data-row]');
const totals = (page: Page) => page.getByRole('group', { name: 'Totals' });
const param = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

test('a search by category, amount and date narrows the list, and comes back after a reload', async ({
  page,
  app,
}) => {
  addGroceries(app.databasePath);
  const db = openDatabase(app.databasePath);
  const expected = db.$client
    .prepare(
      `select a.currency, count(distinct coalesce(t.parent_id, t.id)) as count, sum(t.amount) as net
       from transactions t
       join accounts a on a.id = t.account_id
       join categories c on c.id = t.category_id
       left join transactions w on w.id = t.parent_id
       where c.name = 'Groceries' and abs(t.amount) > 5000 and t.date >= ? and t.date <= ?
         and t.deleted_at is null and w.deleted_at is null
       group by a.currency order by a.currency`,
    )
    .all(`${today().slice(0, 7)}-01`, today()) as {
    currency: 'CAD' | 'USD';
    count: number;
    net: number;
  }[];
  closeDatabase(db);
  const count = expected.reduce((sum, part) => sum + part.count, 0);
  expect(count).toBeGreaterThan(0);

  await page.goto('/transactions');
  await expect(rows(page).first()).toBeVisible();
  await box(page).fill('category:groceries amount:>50 date:this-month');
  const expectFound = async () => {
    await expect(totals(page)).toContainText(`${count} transaction`);
    for (const { currency, net } of expected) {
      await expect(totals(page)).toContainText(`Net ${formatMoney(net, currency)}`);
    }
  };
  await expectFound();
  // The box, the chips and the URL say the same.
  expect(param(page, 'date')).toBe('recent-1-month');
  expect(param(page, 'amount')).toBe('5001..');
  await expect(page.getByRole('button', { name: 'Remove Category: Groceries' })).toBeVisible();
  await expectNoSidewaysScroll(page);

  await page.reload();
  await expect(box(page)).toHaveValue('category:Groceries amount:>50 date:this-month');
  await expectFound();
  await page.getByRole('button', { name: /^Remove Date: / }).click();
  await expect(box(page)).toHaveValue('category:Groceries amount:>50');
  await page.goBack();
  await expect(box(page)).toHaveValue('category:Groceries amount:>50 date:this-month');
});

test('a search is written with the keyboard alone, and a mistake leaves the list as it was', async ({
  page,
}) => {
  await page.goto('/transactions?q=turnip');
  await expect(box(page)).toHaveValue('turnip');
  await expect(rows(page).first()).toBeVisible();
  // The rows can be there before they are added up.
  await expect(totals(page)).toContainText(/^\d+ transaction/);
  const before = await totals(page).innerText();

  await box(page).focus();
  await page.keyboard.press('End');
  await page.keyboard.type(' category:foo');
  await expect(page.getByText('No category is called “foo”.')).toContainText(
    'This search has not run. The list is still the one for “turnip”.',
  );
  await expect(box(page)).toHaveAttribute('aria-invalid', 'true');
  // The first Escape closes the suggestions, and the rest of the page is there again.
  await page.keyboard.press('Escape');
  await expect(totals(page)).toHaveText(before, { useInnerText: true });
  expect(param(page, 'category')).toBeNull();
  await expectNoSidewaysScroll(page);

  // Enter goes to the mistake, and typing replaces it.
  await page.keyboard.press('Enter');
  await page.keyboard.type('groc');
  const list = page.getByRole('listbox', { name: 'Suggestions' });
  await expect(list).toBeInViewport({ ratio: 1 });
  await expect(list.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(box(page)).toHaveValue('turnip category:Groceries ');
  await expect(box(page)).toBeFocused();
  await page.keyboard.type('not:reviewed');
  await expect.poll(() => param(page, 'reviewed')).toBe('no');
  expect(param(page, 'category')).not.toBeNull();

  // A search that works stays, whatever Escape is pressed.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(box(page)).toHaveValue('turnip category:Groceries not:reviewed');

  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const help = page.getByRole('dialog', { name: 'How to search' });
  await expect(help).toBeInViewport({ ratio: 1 });
  await expect(help.getByText('category:groceries')).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
});
