import type { Locator, Page } from '@playwright/test';
import { accountBalance } from '../src/server/lib/ledger';
import { createTransaction } from '../src/server/lib/transactions';
import type { AccountList } from '../src/shared/accounts';
import { addDays, addMonths, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import type { Reference } from '../src/shared/reference';
import { holdFades, letGo } from './fade';
import { changeDatabase, register, withDatabase } from './register';
import { expect, test } from './test';

const row = (page: Page, name: string) =>
  page.locator('[data-row]').filter({ has: page.getByRole('link', { name, exact: true }) });
const names = (page: Page) => page.locator('[data-row] a').allTextContents();

/** How far the page scrolls sideways. */
const overflowOf = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function act(page: Page, name: string, action: string) {
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function addAccount(page: Page, url: string, name: string, opening: string) {
  await page.goto(`${url}/accounts`);
  await page.getByRole('button', { name: 'Add account' }).click();
  const form = page.getByRole('dialog', { name: 'Add an account' });
  await form.getByRole('textbox', { name: 'Name' }).fill(name);
  await form.getByRole('textbox', { name: 'Opening balance' }).fill(opening);
  await form.getByRole('button', { name: 'Add account' }).click();
  await expect(form).toHaveCount(0);
  await expect(row(page, name)).toBeVisible();
}

test('a new account opens with its balance, and counts what was spent the same day', async ({
  page,
  freshApp,
}) => {
  await addAccount(page, freshApp.url, 'Cottage Fund', '1250.50');
  await expect(row(page, 'Cottage Fund')).toContainText('$1,250.50');

  const response = await page.request.get(`${freshApp.url}/api/reference`);
  const { accounts } = (await response.json()) as Reference;
  const accountId = accounts.find(({ name }) => name === 'Cottage Fund')?.id ?? '';
  changeDatabase(freshApp.databasePath, (db) =>
    createTransaction(db, { accountId, amount: -5_050, date: today() }, 'manual'),
  );
  await page.reload();
  await expect(row(page, 'Cottage Fund')).toContainText('$1,200.00');
});

test('a closed account leaves the list and the pickers until it is reopened', async ({
  page,
  freshApp,
}) => {
  const closed = async () => {
    const response = await page.request.get(`${freshApp.url}/api/reference?include=hidden`);
    const { accounts } = (await response.json()) as Reference;
    return accounts.find(({ name }) => name === 'Rainy Day Savings')?.closed;
  };
  await page.goto(`${freshApp.url}/accounts`);
  await act(page, 'Rainy Day Savings', 'Close…');
  const question = page.getByRole('alertdialog', { name: 'Close Rainy Day Savings?' });
  await expect(question).toContainText('It still has a balance of $');
  await question.getByRole('button', { name: 'Close account' }).click();
  await expect(row(page, 'Rainy Day Savings')).toHaveCount(0);
  expect(await closed()).toBe(true);

  await page.getByRole('switch', { name: 'Show closed and hidden (1)' }).click();
  await expect(row(page, 'Rainy Day Savings')).toContainText('Closed');
  await act(page, 'Rainy Day Savings', 'Reopen');
  await expect(row(page, 'Rainy Day Savings')).not.toContainText('Closed');
  expect(await closed()).toBe(false);
});

test('a closed account leaves the account picker', async ({ page, app, devUrl }, { project }) => {
  // The gallery has the picker, on the records that the tests of this worker share.
  const name = `Heron Fund ${project.name}`;
  const data = { name, type: 'savings', openingBalance: 5_000, openingDate: today() };
  const response = await page.request.post(`${app.url}/api/accounts`, { data });
  const { id } = (await response.json()) as { id: string };
  const field = page.getByRole('combobox', { name: 'Search: Account', exact: true });
  const search = async () => {
    await page.goto(`${devUrl}/dev/components`);
    await page.getByRole('combobox', { name: /^Account: / }).press('Enter');
    await expect(field).toBeFocused();
    await page.keyboard.type(name);
    await expect(field).toHaveValue(name);
  };
  const options = page.getByRole('option');
  await search();
  await expect(options).toHaveText([name]);

  await page.goto(`${app.url}/accounts`);
  await act(page, name, 'Close…');
  await page.getByRole('button', { name: 'Close account' }).click();
  await expect(row(page, name)).toHaveCount(0);
  await search();
  await expect(options).toHaveCount(0);
  await page.request.delete(`${app.url}/api/accounts/${id}`, { data: { name } });
});

test('hiding an account says so, keeps the focus and can be undone', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/accounts`);
  await page.getByRole('button', { name: 'Actions for Bills Chequing' }).press('Enter');
  await page.getByRole('menuitem', { name: 'Hide' }).press('Enter');
  await expect(page.getByText('Bills Chequing is hidden')).toBeVisible();
  await expect(row(page, 'Bills Chequing')).toHaveCount(0);
  await expect(page.getByRole('grid', { name: 'Accounts' })).toBeFocused();
  await page.getByRole('button', { name: 'Undo' }).press('Enter');
  await expect(row(page, 'Bills Chequing')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(page.locator('main:focus, main :focus')).toHaveCount(1);
});

test('a row dropped beside its handle does not open the account', async ({ page, freshApp }) => {
  await page.goto(`${freshApp.url}/accounts`);
  const boxOf = async (name: string) => {
    const box = await row(page, name).boundingBox();
    if (!box) throw new Error(`${name} is not on the page`);
    return box;
  };
  await page.getByRole('button', { name: 'Move Travel Card' }).hover();
  const over = await boxOf('Cash Back Card');
  const saved = page.waitForResponse((response) => response.url().endsWith('/order'));
  await page.mouse.down();
  // Beside the name, where a click opens the account.
  await page.mouse.move(over.x + over.width * 0.5, over.y + 6, { steps: 8 });
  await page.mouse.up();
  await saved;
  await expect
    .poll(async () => (await boxOf('Travel Card')).y - (await boxOf('Cash Back Card')).y)
    .toBeLessThan(0);
  await expect(page).toHaveURL(`${freshApp.url}/accounts`);

  // Only the drop is not a click. The next one is.
  await row(page, 'Travel Card').click({ position: { x: over.width * 0.5, y: 6 } });
  await expect(page.getByRole('heading', { level: 1, name: 'Travel Card' })).toBeVisible();
  await expect(page.getByRole('figure', { name: 'Balance over time' })).toBeVisible();
});

test('a refused save keeps the focus in the form', async ({ page }) => {
  await page.goto('/accounts');
  await act(page, 'Bills Chequing', 'Edit…');
  const form = page.getByRole('dialog', { name: 'Edit account' });
  const name = form.getByRole('textbox', { name: 'Name' });
  let answer = () => {};
  await page.route('**/api/accounts/*', async (route) => {
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    // The browser logs an error for a real refusal, which fails the test. A page of HTML will do.
    await route.fulfill({ body: 'not an account', contentType: 'text/html' });
  });
  await name.fill('Household');
  await name.press('Enter');
  await expect(name).toBeDisabled();
  await expect(form.locator(':focus')).toHaveCount(1);
  answer();
  await expect(form.getByRole('alert')).toBeVisible();
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('Household');
});

test('a name that another account has is refused', async ({ page, freshApp, consoleErrors }) => {
  await addAccount(page, freshApp.url, 'Cottage Fund', '10');
  await page.getByRole('button', { name: 'Add account' }).click();
  const form = page.getByRole('dialog', { name: 'Add an account' });
  const name = form.getByRole('textbox', { name: 'Name' });
  await name.fill('cottage  fund');
  await name.press('Enter');
  const alert = form.getByRole('alert');
  await expect(alert).toHaveText('“Cottage Fund” is already the name of another account');
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 409')]);
  await name.fill('Cottage Roof');
  await name.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(row(page, 'Cottage Roof')).toBeVisible();
});

for (const [path, opener, title] of [
  ['/accounts', 'Add account', 'Add an account'],
  ['/settings/categories', 'Add category', 'Add a category'],
  ['/settings/rules', 'Add rule', 'Add a rule'],
] as const) {
  test(`Back asks before it drops what was entered in “${title}”`, async ({ page }, {
    project,
  }) => {
    await page.goto('/settings/tags');
    if (path === '/accounts' && project.name === 'phone') {
      await page.getByRole('button', { name: 'Open menu' }).click();
    }
    // A link of the app, as Back to another document is not the app's to hold.
    await page.locator(`a[href="${path}"]`).filter({ visible: true }).first().click();
    await page.getByRole('button', { name: opener, exact: true }).first().click();
    const form = page.getByRole('dialog', { name: title });
    const name = form.getByRole('textbox', { name: /^Name/ });
    await name.fill('Half done');

    await page.goBack();
    const question = page.getByRole('alertdialog', { name: 'Discard your changes?' });
    await question.getByRole('button', { name: 'Keep editing' }).click();
    await expect(question).toHaveCount(0);
    await expect(name).toHaveValue('Half done');
    await expect(name).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`${path}$`));

    // Forward is an answer too: it stays.
    await page.goBack();
    await expect(question).toBeVisible();
    await page.goForward();
    await expect(question).toHaveCount(0);
    await expect(name).toHaveValue('Half done');
    await expect(name).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`${path}$`));

    await page.goBack();
    await question.getByRole('button', { name: 'Discard changes' }).click();
    await expect(form).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/tags$/);
  });
}

test('another currency for an account with transactions is confirmed first', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  const currency = async () => {
    const response = await page.request.get(`${freshApp.url}/api/reference`);
    const { accounts } = (await response.json()) as Reference;
    return accounts.find(({ name }) => name === 'Bills Chequing')?.currency;
  };
  await page.goto(`${freshApp.url}/accounts`);
  await act(page, 'Bills Chequing', 'Edit…');
  const form = page.getByRole('dialog', { name: 'Edit account' });
  await form.getByRole('combobox', { name: 'Currency' }).click();
  await page.getByRole('option', { name: 'US dollar (USD)' }).click();
  await form.getByRole('button', { name: 'Save' }).click();
  const question = page.getByRole('alertdialog', {
    name: 'Change the currency of Bills Chequing?',
  });
  await expect(question).toContainText(/All [\d,]+ of its transactions keep their figures/);
  await expect(question).toContainText(/[\d,]+ linked transfers are then between two currencies/);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toHaveCount(0);
  await expect(form).toBeVisible();
  expect(await currency()).toBe('CAD');

  await form.getByRole('button', { name: 'Save' }).click();
  await question.getByRole('button', { name: 'Change currency' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Actions for Bills Chequing' })).toBeFocused();
  await expect(row(page, 'Bills Chequing')).toContainText('US$');
  expect(await currency()).toBe('USD');
  // Only the two refusals may be logged, by the browser itself.
  expect(consoleErrors.splice(0)).toEqual(Array(2).fill(expect.stringContaining('status of 409')));
});

test('a form outlives a turn of the phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/accounts');
  await act(page, 'Bills Chequing', 'Edit…');
  const form = page.getByRole('dialog', { name: 'Edit account' });
  await form.getByRole('textbox', { name: 'Name' }).fill('Household');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(
    page.getByRole('columnheader', { name: 'Balance', includeHidden: true }),
  ).toHaveCount(1);
  await expect(form.getByRole('textbox', { name: 'Name' })).toHaveValue('Household');
  await expect(form.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Actions for Bills Chequing' })).toBeFocused();
});

test('the arrow keys keep the active account in view', async ({ page, freshApp }) => {
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 0, height: 360 });
  await page.goto(`${freshApp.url}/accounts`);
  await row(page, 'Car Loan').waitFor();
  await page.getByRole('grid', { name: 'Accounts' }).focus();
  for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Car Loan')).toHaveAttribute('data-active');
  await expect(row(page, 'Car Loan')).toBeInViewport({ ratio: 1 });
  for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowUp');
  await expect(row(page, 'Everyday Chequing')).toBeInViewport({ ratio: 1 });
});

test('a long name fits the page', async ({ page, freshApp }) => {
  const name = 'Joint Household Everyday Expenses';
  const response = await page.request.post(`${freshApp.url}/api/accounts`, {
    data: { name, type: 'line_of_credit', creditLimit: 1_500_000 },
  });
  const { id } = (await response.json()) as { id: string };
  for (const path of ['/accounts', `/accounts/${id}`]) {
    await page.goto(freshApp.url + path);
    await expect(page.getByText(name).first()).toBeVisible();
    expect(await overflowOf(page), path).toBe(0);
  }
  if (test.info().project.name === 'phone') return;

  // The table has its own frame, which gets narrow beside the menu.
  await page.goto(`${freshApp.url}/accounts`);
  const table = page.getByRole('grid', { name: 'Accounts' });
  const credit = page.getByText('$15,000.00 of $15,000.00 left');
  for (const width of [900, 768]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await credit.evaluate((line) => line.scrollWidth - line.clientWidth)).toBe(0);
    const hidden = () =>
      table.evaluate(({ parentElement: frame }) => frame && frame.scrollWidth - frame.clientWidth);
    await expect.poll(hidden, `${width} px`).toBe(0);
  }
});

test('accounts keep the order given with the keyboard and by dragging', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await expect(row(page, 'Everyday Chequing')).toBeVisible();
  expect(await names(page)).toEqual([
    ...['Everyday Chequing', 'Bills Chequing', 'Rainy Day Savings', 'US Dollar Account'],
    ...['Cash Back Card', 'Travel Card', 'Car Loan'],
  ]);

  const saved = () => page.waitForResponse((response) => response.url().endsWith('/order'));
  const handle = page.getByRole('button', { name: 'Move Everyday Chequing' });
  await handle.focus();
  for (let step = 0; step < 2; step++) {
    const answer = saved();
    await page.keyboard.press('ArrowDown');
    await answer;
  }
  await expect(handle).toBeFocused();
  const status = 'Everyday Chequing is now 3 of 4 in Cash';
  await expect(page.getByText(status)).toBeAttached();

  // Past the other card and on to the loan, which is another group.
  const answer = saved();
  await page.getByRole('button', { name: 'Move Cash Back Card' }).hover();
  await page.mouse.down();
  for (const over of ['Travel Card', 'Car Loan']) {
    const box = await row(page, over).boundingBox();
    if (!box) throw new Error(`${over} is not on the page`);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  }
  await page.mouse.up();
  await answer;
  // A key pressed next scrolls the page, and does not move the account again.
  await expect(page.getByRole('button', { name: 'Move Cash Back Card' })).not.toBeFocused();
  await page.keyboard.press('Home');

  await page.reload();
  await expect(row(page, 'Everyday Chequing')).toBeVisible();
  expect(await names(page)).toEqual([
    ...['Bills Chequing', 'Rainy Day Savings', 'Everyday Chequing', 'US Dollar Account'],
    ...['Travel Card', 'Cash Back Card', 'Car Loan'],
  ]);
});

test('subtotals never mix currencies', async ({ page, freshApp }) => {
  const response = await page.request.get(`${freshApp.url}/api/accounts`);
  const { groups } = (await response.json()) as AccountList;
  const cash = groups.find(({ kind }) => kind === 'cash');
  const total = (currency: string) =>
    cash?.accounts
      .filter((account) => account.currency === currency)
      .reduce((sum, { balance }) => sum + balance, 0);
  expect(cash?.subtotals).toEqual([
    { currency: 'CAD', balance: total('CAD') },
    { currency: 'USD', balance: total('USD') },
  ]);
  await page.goto(`${freshApp.url}/accounts`);
  const heading = page.getByRole('gridcell', { name: /^Cash ?\$/ });
  await expect(heading).toHaveText(/^Cash\$[\d,.]+US\$[\d,.]+$/);
});

test('an account is deleted by typing its exact name, with its transactions', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await page.getByRole('link', { name: 'Travel Card' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Travel Card' })).toBeVisible();
  const accountId = page.url().split('/').at(-1) ?? '';
  const refused = await page.request.delete(`${freshApp.url}/api/accounts/${accountId}`, {
    data: { name: 'travel card' },
  });
  expect(refused.status()).toBe(422);

  const countTransactions = () =>
    withDatabase(freshApp.databasePath, (db) =>
      ['=', '<>'].map((compare) =>
        db.$client
          .prepare(`select count(*) from transactions where account_id ${compare} ?`)
          .pluck()
          .get(accountId),
      ),
    );
  const [own, others] = countTransactions();
  expect(own).toBeGreaterThan(100);
  await act(page, 'Travel Card', 'Delete…');
  const question = page.getByRole('alertdialog', { name: 'Delete Travel Card?' });
  const confirm = question.getByRole('button', { name: 'Delete account' });
  await question.getByRole('textbox').fill('Travel');
  await expect(confirm).toBeDisabled();
  await question.getByRole('textbox').fill('Travel Card');
  await confirm.click();
  await expect(page).toHaveURL(`${freshApp.url}/accounts`);
  await expect(row(page, 'Cash Back Card')).toBeVisible();
  await expect(row(page, 'Travel Card')).toHaveCount(0);
  await expect(page.locator('main')).toBeFocused();

  // The payments to the card came from other accounts, which keep their side.
  expect(countTransactions()).toEqual([0, others]);
});

test('the page of an account shows its balance over time, corrections and transactions', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await page.getByRole('link', { name: 'Bills Chequing' }).click();
  const chart = page.getByRole('figure', { name: 'Balance over time' });
  await expect(chart).toBeVisible();
  await expect(chart.locator('path.recharts-line-curve')).toBeVisible();
  const accountId = page.url().split('/').at(-1) ?? '';

  await page.getByRole('button', { name: /^Period:/ }).click();
  await page.getByRole('button', { name: 'All time' }).click();
  await expect(page.getByRole('button', { name: 'Period: All time' })).toBeVisible();
  await expect(chart.getByRole('row').nth(100)).toBeAttached();
  // The period belongs to the address, so it outlives a reload and another page.
  await expect(page).toHaveURL(/\?range=all$/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Period: All time' })).toBeVisible();
  await page.getByRole('link', { name: 'All accounts' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Period: All time' })).toBeVisible();

  const balance = page.getByRole('region', { name: 'Balance', exact: true });
  await act(page, 'Bills Chequing', 'Correct the balance…');
  const form = page.getByRole('dialog', { name: 'Correct the balance' });
  await form.getByRole('textbox', { name: 'Right balance' }).fill('99.99');
  await form.getByRole('button', { name: 'Save correction' }).click();
  await expect(form).toHaveCount(0);
  await expect(balance).toContainText('Balance today$99.99');
  await page.getByRole('button', { name: /^Remove the correction/ }).press('Enter');
  await expect(balance).not.toContainText('$99.99');
  await expect(page.getByRole('heading', { name: 'Balance corrections' })).toBeFocused();

  // The register stands on the page and moves the balance above it.
  const register = page.getByRole('region', { name: 'Transactions' });
  const added = register.locator('tr[data-row]').filter({ hasText: 'Lantern Books' });
  await expect(register.getByRole('group', { name: 'Totals' })).toContainText(/[1-9] transactions/);
  const balanceNow = () =>
    withDatabase(freshApp.databasePath, (db) => accountBalance(db, accountId, today()));
  const before = balanceNow() ?? 0;
  await register.getByRole('button', { name: 'Add transaction' }).click();
  const add = page.getByRole('dialog', { name: 'Add a transaction' });
  await expect(add.getByRole('combobox', { name: /^Account: / })).toContainText('Bills Chequing');
  await add.getByLabel('Payee').fill('Lantern Books');
  await add.getByLabel('Amount', { exact: true }).fill('12.34');
  await add.getByRole('button', { name: 'Add transaction' }).click();
  await expect(add).toHaveCount(0);
  await expect(added).toContainText('-$12.34');
  expect(balanceNow()).toBe(before - 1234);
  await expect(balance).toContainText(`Balance today${formatMoney(before - 1234, 'CAD')}`);
  expect(await overflowOf(page)).toBe(0);
});

test('the server says what day it is, also to a browser that is a day ahead', async ({
  page,
  freshApp,
}) => {
  const on = today();
  await page.clock.setFixedTime(new Date(`${addDays(on, 1)}T12:00:00`));
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  await page.goto(`${freshApp.url}/accounts`);
  await row(page, 'Everyday Chequing').getByRole('link').click();
  const from = `${addMonths(on, -2).slice(0, 7)}-01`;
  await expect.poll(() => asked.join('\n')).toContain(`?to=${on}&from=${from}`);
  await act(page, 'Everyday Chequing', 'Correct the balance…');
  await expect(page.getByRole('textbox', { name: 'At the end of' })).toHaveValue(on);
});

test('a dialog that fades out leaves the focus to what was opened meanwhile', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/accounts`);
  await holdFades(page);
  // By their text, as those that are closing are hidden from the names.
  const dialog = page.locator('[role$=dialog]');
  const menu = page.locator('[role=menu]');
  const add = page.getByRole('button', { name: 'Add account' });
  const actions = page.getByRole('button', { name: 'Actions for Everyday Chequing' });
  const choose = async (name: string, action: string) => {
    await page.getByRole('button', { name: `Actions for ${name}` }).press('Enter');
    await page.getByRole('menuitem', { name: action, exact: true }).press('Enter');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await letGo(menu);
  };
  const openers = {
    'Add account': () => add.click(),
    'Edit…': () => choose('Travel Card', 'Edit…'),
    'Delete…': () => choose('Travel Card', 'Delete…'),
  };
  for (const [name, open] of Object.entries(openers)) {
    await open();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await actions.press('Enter');
    await expect(menu.locator(':focus')).toBeVisible();
    await expect(dialog, `${name} is still there`).toHaveCount(1);
    await letGo(dialog);
    await expect(dialog).toHaveCount(0);
    await expect(menu.locator(':focus'), name).toBeVisible();
    await page.keyboard.press('Escape');
    await letGo(menu);
    await expect(menu).toHaveCount(0);
  }

  // The next one can be a dialog as well, which may be closing too by the time the first is gone.
  const [first, next] = ['Add an account', 'Edit account'].map((text) =>
    dialog.filter({ hasText: text }),
  ) as [Locator, Locator];
  for (const closesFirst of [false, true]) {
    await add.click();
    await first.getByRole('button', { name: 'Cancel' }).click();
    await choose('Everyday Chequing', 'Edit…');
    await expect(next.locator(':focus')).toHaveCount(1);
    if (closesFirst) await next.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(2);
    await letGo(first);
    await expect(dialog).toHaveCount(1);
    if (!closesFirst) {
      await expect(next.locator(':focus')).toHaveCount(1);
      await next.getByRole('button', { name: 'Cancel' }).click();
    }
    await letGo(next);
    await expect(dialog).toHaveCount(0);
    await expect(actions).toBeFocused();
  }
});

test('figures and rows that could not be refreshed stay, and say so until all of them are new', async ({
  page,
  consoleErrors,
  freshApp: { url, databasePath },
}) => {
  const id = withDatabase(
    databasePath,
    (db) =>
      db.query.accounts
        .findMany()
        .sync()
        .find(({ name }) => name === 'Everyday Chequing')?.id,
  );
  let isBroken = false;
  let refused = 0;
  for (const asked of [`**/api/accounts/${id}?*`, '**/api/transactions?*', '**/totals?*']) {
    await page.route(asked, (route) => {
      if (!isBroken) return route.continue();
      refused += 1;
      const error = { code: 'validation', message: 'Refused by the test' };
      return route.fulfill({ status: 400, json: { error } });
    });
  }
  let nextPages = 0;
  page.on('requestfinished', (request) => {
    if (/\/api\/transactions\?.*cursor=/.test(request.url())) nextPages += 1;
  });
  const balanceNow = () =>
    formatMoney(
      withDatabase(databasePath, (db) => accountBalance(db, id as string, today())) as number,
      'CAD',
    );
  await page.goto(`${url}/accounts/${id}`);
  const balance = page.getByRole('region', { name: 'Balance', exact: true });
  const before = balanceNow();
  await expect(balance).toContainText(before);
  const rows = register(page).locator('tr[data-row]');
  await expect(rows.first()).toBeVisible();
  const added = rows.filter({ hasText: 'Lighthouse Kiosk' });
  /** In the frame of the table, or the page where the table has none. */
  const scrollRows = (to: 'start' | 'end') =>
    rows.first().evaluate((row, to) => {
      let box: Element | null = row.parentElement;
      while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
      const frame = box ?? document.documentElement;
      frame.scrollTo(0, to === 'end' ? frame.scrollHeight : 0);
    }, to);
  const notice = page.getByText(
    'These figures could not be refreshed, so they may be out of date.',
  );

  // A change from elsewhere, which the page learns of when the owner comes back to it.
  const response = await page.request.post(`${url}/api/transactions`, {
    data: { accountId: id, date: today(), amount: -45_00, payeeName: 'Lighthouse Kiosk' },
  });
  expect(response.ok()).toBe(true);
  await expect(notice).toHaveCount(0);
  isBroken = true;
  await page.evaluate(() =>
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
  );
  await expect(notice).toBeVisible();
  await expect(balance).toContainText(before);
  await expect(rows.first()).toBeVisible();
  expect(await overflowOf(page)).toBe(0);

  // The figures stay old, although the next rows load.
  await expect.poll(() => refused).toBeGreaterThanOrEqual(3);
  isBroken = false;
  await scrollRows('end');
  await expect.poll(() => nextPages).toBeGreaterThan(0);
  await expect(notice).toHaveCount(1);

  const again = page.getByRole('button', { name: 'Try again' });
  await again.focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(again).toHaveCount(0);
  await expect(page.getByRole('main')).toBeFocused();
  await expect(balance).toContainText(balanceNow());
  expect(balanceNow()).not.toBe(before);
  await scrollRows('start');
  await expect(added).toBeVisible();
  expect(consoleErrors.splice(0)).toEqual(
    Array(refused).fill(expect.stringContaining('a status of 400')),
  );
});
