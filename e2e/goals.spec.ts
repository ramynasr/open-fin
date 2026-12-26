import type { Page } from '@playwright/test';
import type { AccountList } from '../src/shared/accounts';
import { addDays, formatDate, today } from '../src/shared/dates';
import { formatMoney } from '../src/shared/money';
import { holdFades, letGo } from './fade';
import { expect, test } from './test';

const savings = 'Rainy Day Savings';

/** What the savings account holds, and what no goal has set aside. */
async function readSavings(page: Page, url: string) {
  const response = await page.request.get(`${url}/api/accounts`);
  const { groups } = (await response.json()) as AccountList;
  const found = groups.flatMap(({ accounts }) => accounts).find(({ name }) => name === savings);
  if (!found) throw new Error(`No account named ${savings}`);
  return found;
}

/** Opens the menu of the goal and picks an action, with the keyboard. */
async function act(page: Page, goal: string, action: string) {
  await page.getByRole('button', { name: `Actions for ${goal}` }).press('Enter');
  await page.getByRole('menuitem', { name: action, exact: true }).press('Enter');
}

async function chooseAccount(page: Page, label: string) {
  await page.getByRole('combobox', { name: new RegExp(`^${label}: `) }).press('Enter');
  await expect(page.getByRole('combobox', { name: /^Search: / })).toBeFocused();
  await page.keyboard.type(savings);
  await expect(page.getByRole('option', { name: savings })).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

async function addGoal(page: Page, name: string, target: string) {
  await page.getByRole('button', { name: 'Add goal' }).first().press('Enter');
  const form = page.getByRole('dialog', { name: 'Add a goal' });
  await form.getByRole('textbox', { name: 'What for' }).fill(name);
  await chooseAccount(page, 'Usual account');
  await form.getByRole('textbox', { name: 'Target' }).fill(target);
  await form.getByRole('textbox', { name: 'Wanted by' }).fill(addDays(today(), 200));
  return form;
}

test('a goal from the first dollar to the last', async ({ page, freshApp, consoleErrors }) => {
  const { url } = freshApp;
  const before = await readSavings(page, url);
  const money = (amount: number) => formatMoney(amount, 'CAD');

  await page.goto(`${url}/goals`);
  const form = await addGoal(page, 'Garden shed', '500');
  await form.getByRole('button', { name: 'Add goal' }).press('Enter');
  await expect(form).toHaveCount(0);
  await page.getByRole('link', { name: 'Garden shed', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Garden shed' })).toBeVisible();
  const progress = page.getByRole('progressbar', { name: 'Saved' });
  await expect(progress).toHaveAttribute('aria-valuetext', '$0.00 of $500.00');

  // Contributing moves the goal forward and takes from what is available, not from the balance.
  await page.getByRole('button', { name: 'Contribute' }).press('Enter');
  const contribute = page.getByRole('dialog', { name: 'Contribute to Garden shed' });
  await expect(contribute).toContainText(`${money(before.available)} is not set aside yet.`);
  await contribute.getByRole('textbox', { name: 'Amount' }).fill('200');
  await page.keyboard.press('Enter');
  await expect(contribute).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-valuetext', '$200.00 of $500.00');
  await expect(page.getByRole('region', { name: 'Where the money is' })).toContainText(
    money(before.available - 20_000),
  );
  expect(await readSavings(page, url)).toMatchObject({
    balance: before.balance,
    setAside: before.setAside + 20_000,
    available: before.available - 20_000,
  });
  await page.goto(`${url}/accounts`);
  await expect(
    page.locator('[data-row]').filter({ has: page.getByRole('link', { name: savings }) }),
  ).toContainText(`${money(before.available - 20_000)} available`);
  await page.goBack();

  // Spending it on the goal frees the money and keeps the progress.
  await act(page, 'Garden shed', 'Withdraw…');
  const withdraw = page.getByRole('dialog', { name: 'Withdraw from Garden shed' });
  await withdraw.getByRole('textbox', { name: 'Amount' }).fill('201');
  await page.keyboard.press('Enter');
  await expect(withdraw.getByRole('alert')).toHaveText(
    `On ${formatDate(today())} this goal has less than that set aside in ${savings}`,
  );
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);
  await withdraw.getByRole('textbox', { name: 'Amount' }).fill('150');
  // The refusal was about the other amount.
  await expect(withdraw.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(withdraw).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-valuetext', '$200.00 of $500.00');
  // Taking the rest back for something else does not.
  await act(page, 'Garden shed', 'Withdraw…');
  await withdraw.getByRole('radio', { name: 'Something else' }).check();
  await withdraw.getByRole('textbox', { name: 'Amount' }).fill('50');
  await page.keyboard.press('Enter');
  await expect(withdraw).toHaveCount(0);
  await expect(progress).toHaveAttribute('aria-valuetext', '$150.00 of $500.00');
  expect(await readSavings(page, url)).toMatchObject({
    balance: before.balance,
    available: before.available,
  });

  await act(page, 'Garden shed', 'Complete…');
  const question = page.getByRole('alertdialog', { name: 'Complete Garden shed?' });
  await expect(question).toContainText('$350.00 short of its target');
  await question.getByRole('button', { name: 'Complete goal' }).press('Enter');
  await expect(question).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Progress' })).toContainText('Completed on');
  await expect(page.getByRole('button', { name: 'Contribute' })).toHaveCount(0);

  // A withdrawal that is undone would set money aside again, which a completed goal does not take.
  const entries = page.getByRole('grid', { name: 'Contributions and withdrawals' });
  await entries.getByText('Spent on the goal').click();
  const withdrawal = page.getByRole('dialog', { name: 'Spent on the goal: Garden shed' });
  await withdrawal.getByRole('textbox', { name: 'Amount' }).fill('100');
  await withdrawal.getByRole('button', { name: 'Save' }).press('Enter');
  const reason = 'This goal is completed. Reopen the goal to set more aside.';
  await expect(withdrawal.getByRole('alert')).toHaveText(reason);
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);
  await withdrawal.getByRole('button', { name: 'Cancel' }).press('Enter');
  await page.getByRole('button', { name: 'Discard changes' }).press('Enter');
  await expect(withdrawal).toHaveCount(0);
  await expect(entries).toContainText('-$150.00');
  await expect(progress).toHaveAttribute('aria-valuetext', '$150.00 of $500.00');
  await act(page, 'Garden shed', 'Reopen');
  await expect(page.getByRole('button', { name: 'Contribute' })).toBeVisible();
});

test('a goal cannot set aside more than its account has left', async ({
  page,
  freshApp,
  consoleErrors,
}) => {
  const { available } = await readSavings(page, freshApp.url);
  await page.goto(`${freshApp.url}/goals`);
  const form = await addGoal(page, 'Sailboat', '900000');
  const already = form.getByRole('textbox', { name: 'Already saved' });
  await already.fill(String((available + 1) / 100));
  await form.getByRole('button', { name: 'Add goal' }).press('Enter');
  await expect(form.getByRole('alert')).toContainText(formatMoney(available, 'CAD'));
  expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);

  await already.fill(String(available / 100));
  await form.getByRole('button', { name: 'Add goal' }).press('Enter');
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('listitem', { name: 'Sailboat' })).toContainText(
    `${formatMoney(available, 'CAD')} set aside`,
  );
  expect((await readSavings(page, freshApp.url)).available).toBe(0);
});

test('the last entry of a goal is deleted, and the focus goes to the actions of the goal', async ({
  page,
  freshApp,
}) => {
  await page.goto(`${freshApp.url}/goals`);
  const form = await addGoal(page, 'Tree house', '500');
  await form.getByRole('textbox', { name: 'Already saved' }).fill('20');
  await form.getByRole('button', { name: 'Add goal' }).press('Enter');
  await expect(form).toHaveCount(0);
  await page.getByRole('link', { name: 'Tree house', exact: true }).press('Enter');
  const entries = page.getByRole('grid', { name: 'Contributions and withdrawals' });
  await expect(entries.locator('[data-row]')).toHaveCount(1);
  await entries.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).press('Enter');
  // The form and its question fade out together, and the question goes along with the form.
  await holdFades(page);
  await page.getByRole('button', { name: 'Delete entry' }).press('Enter');
  await expect(page.locator('[role$=dialog][data-closed]')).toHaveCount(2);
  await expect(entries).toHaveCount(0);
  await letGo(page.locator('[role=dialog]'));
  await expect(page.locator('[role$=dialog]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Actions for Tree house' })).toBeFocused();
});
