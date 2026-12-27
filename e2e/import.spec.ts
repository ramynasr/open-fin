import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { saveAnchor } from '../src/server/lib/anchors';
import { addDays, today } from '../src/shared/dates';
import { formatDate } from '../src/web/lib/date-text';
import { changeDatabase, editor, expectNoSidewaysScroll, row, tabTo } from './register';
import { expect, test } from './test';

const overflowOf = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const total = (page: Page, label: string) =>
  page.locator('dl > div').filter({ hasText: label }).locator('dd > span').first();

/** An empty account, so that nothing the other tests do can match what is imported. */
async function addAccount(page: Page, url: string, name: string) {
  const response = await page.request.post(`${url}/api/accounts`, {
    data: { name, type: 'chequing' },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string }).id;
}

/** Chooses a fixture for the account that is open on the import page. */
async function choose(page: Page, file: string, path = `fixtures/imports/${file}`) {
  await page.getByLabel('Statement file').setInputFiles(path);
  const name = basename(file);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Chooses from a menu, and waits until it is gone: it would be in the way of the next one. */
async function pick(page: Page, menu: Locator, option: string) {
  await menu.click();
  await page.getByRole('option', { name: option }).click();
  await expect(page.getByRole('option')).toHaveCount(0);
}

/** Agrees to all that is asked, one after another. A question can wait for the one before it. */
async function agreeToAll(page: Page) {
  const agree = page.getByRole('button', { name: 'This is right' });
  const open = page.getByRole('list', { name: 'Still open' }).getByRole('listitem');
  await expect(agree.first()).toBeVisible();
  while ((await open.count()) > 0) {
    await expect(agree.first()).toBeEnabled();
    const before = await open.count();
    await agree.first().click();
    await expect(open).not.toHaveCount(before);
  }
}

async function openAccount(page: Page, name: string) {
  await page.getByRole('link', { name, exact: true }).click();
  // The page before it has a link to the import too.
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Opens the import from the account's page, as an owner would. */
async function importInto(page: Page, url: string, name: string, file: string, path?: string) {
  await page.goto(`${url}/accounts`);
  await openAccount(page, name);
  await page.getByRole('link', { name: 'Import' }).last().click();
  await expect(page.getByRole('combobox', { name: 'Account' })).toContainText(name);
  await choose(page, file, path);
}

async function balanceIs(page: Page, url: string, name: string, balance: string) {
  await page.goto(`${url}/accounts`);
  const row = page
    .locator('[data-row]')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
  await expect(row).toContainText(balance);
}

test('a CSV is mapped, flags the two rows that are already here, and can be undone', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Otter Chequing';
  await addAccount(page, url, name);
  await importInto(page, url, name, 'signed.csv');

  await page.getByRole('button', { name: 'Change this' }).click();
  await expect(page.getByText('2150.00 · -84.17 · -4.75')).toBeVisible();
  // The rows follow the mapping: without its column the payee is gone, and back with it.
  const payees = page.getByRole('combobox', { name: 'What Description holds' });
  await payees.click();
  await page.getByRole('option', { name: 'Not used' }).click();
  await expect(page.getByText('Lantern Books, Upstairs')).toHaveCount(0);
  await payees.click();
  await page.getByRole('option', { name: 'Payee' }).click();
  await expect(page.getByText('Lantern Books, Upstairs')).toBeVisible();
  await expect(page.getByText('$4,300.00 in, $221.27 out')).toBeVisible();
  expect(await overflowOf(page)).toBe(0);

  // No balance comes before the oldest row, so only the owner can say which way that money went.
  const oldest = page.getByRole('region', { name: 'Nothing in this file proves which way' });
  await expect(oldest.getByRole('listitem')).toHaveCount(1);
  await expect(oldest).toContainText('$2,150.00 came in');
  await agreeToAll(page);
  await page.getByRole('checkbox', { name: 'Give this way to read a file a name' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Otter download');
  await page.getByRole('button', { name: 'Import 7 transactions' }).click();
  await expect(page.getByText('7 added.')).toBeVisible();
  await balanceIs(page, url, name, '$5,078.73');

  await importInto(page, url, name, 'signed-later.csv');
  await expect(page.getByText('Read with “Otter download”')).toContainText('for Otter Chequing.');
  await expect(total(page, 'Added')).toHaveText('3');
  await expect(total(page, 'Left out')).toHaveText('2');
  await page.getByRole('radio', { name: 'Already here 2' }).click();
  await expect(page.getByText('Copper Kite Cinema')).toHaveCount(0);
  await expect(page.getByText('Mossy Pine Hydro').first()).toBeVisible();
  await page.getByRole('button', { name: 'Import 3 transactions' }).click();
  await expect(page.getByText('3 added, 2 already here.')).toBeVisible();
  await balanceIs(page, url, name, '$4,985.93');

  await page.goto(`${url}/settings/import`);
  await page.getByRole('button', { name: 'Undo signed-later.csv' }).click();
  const question = page.getByRole('alertdialog', { name: 'Undo signed-later.csv?' });
  await expect(question).toContainText(
    '3 transactions will be removed. 1 balance from the file will be removed.',
  );
  await question.getByRole('button', { name: 'Undo import' }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByText('Undone', { exact: true })).toBeVisible();
  await balanceIs(page, url, name, '$5,078.73');

  // The way it was read in stays until the owner says otherwise.
  await page.goto(`${url}/settings/import`);
  const forget = page.getByRole('button', { name: 'Forget Otter download' });
  await forget.click();
  const which = page.getByRole('alertdialog', { name: 'Forget “Otter download”?' });
  await expect(which).toContainText('Otter Chequing · CSV');
  await which.getByRole('button', { name: 'Cancel' }).click();
  await expect(which).toHaveCount(0);
  await forget.click();
  await which.getByRole('button', { name: 'Forget it' }).click();
  await expect(which).toHaveCount(0);
  await expect(forget).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Saved ways to read a file' })).toBeFocused();
});

test('the page of an account says that a balance is from an import, also where it does not add up', async ({
  page,
  freshApp: { url, databasePath },
}) => {
  const name = 'Merlin Chequing';
  const data = { name, type: 'chequing', openingBalance: 100_000, openingDate: '2026-03-01' };
  const response = await page.request.post(`${url}/api/accounts`, { data });
  const { id } = (await response.json()) as { id: string };
  await importInto(page, url, name, 'signed.csv');
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 7 transactions' }).click();
  await expect(page.getByText('7 added.')).toBeVisible();

  await page.goto(`${url}/accounts/${id}`);
  const corrections = page.getByRole('region', { name: 'Balance corrections' });
  const entry = corrections.getByRole('listitem');
  await expect(entry).toHaveText('Mar 16, 2026From an import$5,078.73');
  await expect(entry.getByRole('button')).toHaveCount(0);

  await row(page, 'Lantern Books').getByText('Lantern Books').click();
  await editor(page).getByLabel('Amount', { exact: true }).fill('100');
  await editor(page).getByRole('button', { name: 'Save' }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(row(page, 'Lantern Books')).toContainText('-$100.00');
  await expect(entry).toHaveText('Mar 16, 2026From an import$5,078.73');
  if (test.info().project.name === 'desktop') {
    await page.getByRole('button', { name: 'Columns' }).click();
    await page.getByRole('checkbox', { name: 'Balance' }).click();
    await page.keyboard.press('Escape');
    // The pay of $2,150.00 comes between these two, and the bank's balance takes over with it.
    await expect(row(page, 'Mossy Pine Hydro')).toContainText('$2,859.93');
    await expect(row(page, 'Mar 16')).toContainText('$5,078.73');
  }

  // A long list, with amounts as wide as they get, scrolls within its own height.
  changeDatabase(databasePath, (db) => {
    for (let day = 1; day <= 30; day += 1) {
      const source = day % 2 ? 'import' : 'manual';
      const date = `2026-04-${String(day).padStart(2, '0')}`;
      saveAnchor(db, { accountId: id, date, balance: -1_234_567_890, source });
    }
  });
  await page.reload();
  await expect(entry).toHaveCount(31);
  await expectNoSidewaysScroll(page, corrections);
  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoSidewaysScroll(page, corrections);
});

test('an OFX file imported twice adds nothing the second time', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Heron Chequing';
  await addAccount(page, url, name);
  await importInto(page, url, name, 'bank-sgml.ofx');
  await page.getByRole('button', { name: 'Import 4 transactions' }).click();
  await expect(page.getByText('4 added.')).toBeVisible();
  await balanceIs(page, url, name, '$2,840.50');

  await importInto(page, url, name, 'bank-sgml.ofx');
  await expect(page.getByText('You imported this same file on')).toBeVisible();
  await expect(total(page, 'Added')).toHaveText('0');
  await expect(total(page, 'Left out')).toHaveText('4');
  await page.getByRole('button', { name: 'Finish without changes' }).click();
  await expect(page.getByText('4 already here.')).toBeVisible();
  await balanceIs(page, url, name, '$2,840.50');
});

test('an export of the app adds nothing here, and comes in whole where it is new', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Plover Chequing';
  const accountId = await addAccount(page, url, name);
  const add = async (data: object) =>
    expect((await page.request.post(`${url}/api/transactions`, { data })).ok()).toBe(true);
  const base = { accountId, date: today() };
  await add({
    ...base,
    amount: -4210,
    parts: [{ amount: -4000, notes: 'Paint' }, { amount: -210 }],
  });
  await add({ ...base, amount: 5000, notes: "'=two\nlines" });
  const response = await page.request.get(`${url}/api/transactions/export?account=${accountId}`);
  const text = await response.text();

  const path = test.info().outputPath('export.csv');
  await writeFile(path, text);
  await page.goto(`${url}/settings/import`);
  await choose(page, 'export.csv', path);
  await expect(page.getByText('This is an export of Open Fin')).toBeVisible();
  await expect(page.getByRole('combobox', { name: `Account for ${name}` })).toContainText(name);
  await expect(total(page, 'Added')).toHaveText('0');
  await expect(total(page, 'Left out')).toHaveText('2');

  // As from another database, where all ids are others and the account has the same name.
  const rename = await page.request.patch(`${url}/api/accounts/${accountId}`, {
    data: { name: 'Plover before' },
  });
  expect(rename.ok()).toBe(true);
  await addAccount(page, url, name);
  await writeFile(path, text.replaceAll(/\b0([0-9a-f]{7}(?:-[0-9a-f]{4}){3}-)/g, '1$1'));
  await page.goto(`${url}/settings/import`);
  await choose(page, 'export.csv', path);
  await expect(page.getByText('Split into 2')).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await page.getByRole('button', { name: 'Import 2 transactions' }).click();
  await expect(page.getByText('2 added.')).toBeVisible();
  await balanceIs(page, url, name, '$7.90');
});

test('one file of RBC fills accounts in two currencies, and its QFX file adds nothing', async ({
  page,
  freshApp: { url },
}) => {
  const accounts: [ending: string, name: string, type: string, currency: string][] = [
    ['Chequing ending in 0001', 'Teal Everyday', 'chequing', 'CAD'],
    ['Savings ending in 0002', 'Teal Rainy Days', 'savings', 'CAD'],
    ['Savings ending in 0003', 'Teal Dollars', 'savings', 'USD'],
    ['Visa ending in 4242', 'Teal Card', 'credit_card', 'CAD'],
    ['Visa ending in 5151', 'Teal Dollar Card', 'credit_card', 'USD'],
  ];
  for (const [, name, type, currency] of accounts) {
    const data = { name, type, currency, institution: 'RBC' };
    expect((await page.request.post(`${url}/api/accounts`, { data })).ok()).toBe(true);
  }
  const upload = async (name: string, text: string) => {
    await page.goto(`${url}/settings/import`);
    await page.getByLabel('Statement file').setInputFiles(`fixtures/imports/ca/${name}`);
    await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
    await expect(page.getByText(text)).toBeVisible();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await upload('rbc.csv', 'It looks like a file from RBC');
  for (const [file, name] of accounts) {
    await pick(page, page.getByRole('combobox', { name: `Account for ${file}` }), name);
  }
  for (const [file] of accounts) {
    const ways = page.getByRole('region', { name: `${file}: Nothing in this file proves` });
    await expect(ways).toBeVisible();
  }
  const card = page.getByRole('region', { name: 'Visa ending in 4242' });
  await expect(card).toContainText('Copper Kite Cinema Toronto On$23.50 went out');
  expect(await overflowOf(page)).toBe(0);
  await expect(page.getByRole('button', { name: /^Import 16/ })).toBeDisabled();
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 16 transactions' }).click();
  await expect(page.getByText('16 added.')).toBeVisible();
  await balanceIs(page, url, 'Teal Everyday', '$1,313.83');
  await balanceIs(page, url, 'Teal Dollars', '-US$38.88');

  await upload('rbc.csv', 'Read with “RBC”');
  await expect(page.getByRole('list', { name: 'Still open' })).toHaveCount(0);
  await expect(total(page, 'Added')).toHaveText('0');
  await page.getByRole('button', { name: 'Finish without changes' }).click();
  await expect(page.getByText('16 already here.')).toBeVisible();

  await upload('rbc.qfx', 'It looks like a file from RBC');
  await expect(total(page, 'Added')).toHaveText('0');
  const check = page.getByRole('region', { name: 'never seen a real file from this bank' });
  await expect(check).toHaveCount(5);
  await agreeToAll(page);
  await page.getByRole('button', { name: /^(Import \d|Finish)/ }).click();
  await expect(page.getByText(/already here/)).toBeVisible();
  await expect(page.getByText(/added/)).toHaveCount(0);
  await balanceIs(page, url, 'Teal Everyday', '$1,313.83');
});

test('files dropped into the watched folder wait for the owner, and add nothing twice', async ({
  page,
  freshApp: { url },
}, testInfo) => {
  // A file has to stay as it is for some seconds before it is read.
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('statements');
  await mkdir(folder, { recursive: true });
  const accounts = [
    ['Chequing ending in 0001', 'Teal Everyday', 'chequing', 'CAD'],
    ['Savings ending in 0002', 'Teal Rainy Days', 'savings', 'CAD'],
    ['Savings ending in 0003', 'Teal Dollars', 'savings', 'USD'],
    ['Visa ending in 4242', 'Teal Card', 'credit_card', 'CAD'],
    ['Visa ending in 5151', 'Teal Dollar Card', 'credit_card', 'USD'],
  ];
  for (const [, name, type, currency] of accounts) {
    const data = { name, type, currency, institution: 'RBC' };
    expect((await page.request.post(`${url}/api/accounts`, { data })).ok()).toBe(true);
  }
  const open = async () => {
    await page.goto(`${url}/settings/import`);
    await expect(page.getByRole('heading', { name: 'Watched folder' })).toBeVisible();
  };
  const drop = (from: string, name = from) =>
    copyFile(`fixtures/imports/ca/${from}`, join(folder, name));
  const arrived = (name: string) =>
    expect(page.getByRole('link', { name, exact: true })).toBeVisible({ timeout: 30_000 });

  await open();
  await page.getByRole('textbox', { name: 'Folder' }).fill(folder);
  await page.getByRole('button', { name: 'Watch this folder' }).click();
  await expect(page.getByText('Open Fin looks at it every few seconds.')).toBeVisible();
  await drop('rbc.csv');
  await arrived('rbc.csv');
  expect(await overflowOf(page)).toBe(0);
  await page.getByRole('link', { name: 'rbc.csv', exact: true }).click();
  for (const [file = '', name = ''] of accounts) {
    await pick(page, page.getByRole('combobox', { name: `Account for ${file}` }), name);
  }
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 16 transactions' }).click();
  await expect(page.getByText('16 added.')).toBeVisible();
  await balanceIs(page, url, 'Teal Everyday', '$1,313.83');
  await balanceIs(page, url, 'Teal Dollars', '-US$38.88');

  // The same file again is no import at all, and another file of the same days adds nothing.
  await open();
  await drop('rbc.csv', 'rbc again.csv');
  const files = page.getByRole('list', { name: 'Files in the folder' });
  await expect(files).toContainText('It is already imported.', { timeout: 30_000 });
  await drop('rbc.qfx');
  await arrived('rbc.qfx');
  await expect(page.getByRole('link', { name: 'rbc again.csv' })).toHaveCount(0);
  await page.getByRole('link', { name: 'rbc.qfx', exact: true }).click();
  await expect(total(page, 'Added')).toHaveText('0');
  await agreeToAll(page);
  await page.getByRole('button', { name: /^(Import \d|Finish)/ }).click();
  await expect(page.getByText(/already here/)).toBeVisible();
  await expect(page.getByText(/added/)).toHaveCount(0);

  // By now all is known and agreed to, so the next one needs nobody.
  await open();
  await page.getByRole('switch', { name: 'Import by itself what needs no check' }).click();
  await page.getByRole('switch', { name: /^Move imported files/ }).click();
  const names = (await readFile('fixtures/imports/ca/rbc.csv', 'utf8')).split('\n')[0];
  const row = 'Chequing,00000-1110001,4/7/2026,,"Service fee","MONTHLY FEE",-4.00,';
  await writeFile(join(folder, 'april.csv'), `${names}\n${row}\n`);
  await arrived('april.csv');
  await expect(page.getByText('1 added', { exact: true }).first()).toBeVisible();
  await expect.poll(() => readdir(folder), { timeout: 30_000 }).toEqual(['Imported']);
  expect((await readdir(join(folder, 'Imported'))).sort()).toEqual([
    ...['april.csv', 'rbc again.csv', 'rbc.csv', 'rbc.qfx'],
  ]);
  await balanceIs(page, url, 'Teal Everyday', '$1,309.83');
});

test('an OFX file in the folder needs nobody once one of its account was imported by hand', async ({
  page,
  freshApp: { url },
}, testInfo) => {
  // A file has to stay as it is for some seconds before it is read.
  test.setTimeout(120_000);
  const folder = testInfo.outputPath('statements');
  await mkdir(folder, { recursive: true });
  const name = 'Heron Chequing';
  await addAccount(page, url, name);
  await importInto(page, url, name, 'bank-sgml.ofx');
  await page.getByRole('button', { name: 'Import 4 transactions' }).click();
  await expect(page.getByText('4 added.')).toBeVisible();

  await page.goto(`${url}/settings/import`);
  const path = page.getByRole('textbox', { name: 'Folder' });
  const byItself = page.getByRole('switch', { name: 'Import by itself what needs no check' });
  const move = page.getByRole('switch', { name: /^Move imported files/ });
  await path.fill(folder);
  await page.getByRole('button', { name: 'Watch this folder' }).click();
  await byItself.click();
  await move.click();
  await expect(move).toBeChecked();
  const march = await readFile('fixtures/imports/bank-sgml.ofx', 'utf8');
  const may = march
    .replaceAll('202603', '202605')
    .replaceAll('T-000', 'T-100')
    .replace('2840.50', '4700.00');
  await writeFile(join(folder, 'may.ofx'), may);
  await expect.poll(() => readdir(folder), { timeout: 30_000 }).toEqual(['Imported']);
  await expect(page.getByRole('link', { name: 'may.ofx', exact: true })).toBeVisible();
  await expect(page.getByText('Waiting for you')).toHaveCount(0);

  // The choices were for that folder, and not for the next one.
  await page.getByRole('button', { name: 'Stop watching' }).click();
  await expect(byItself).toHaveCount(0);
  await path.fill(folder);
  await page.getByRole('button', { name: 'Watch this folder' }).click();
  await expect(byItself).not.toBeChecked();
  await expect(move).not.toBeChecked();
  // It is what the file says, and more than its rows add up to.
  await balanceIs(page, url, name, '$4,700.00');
});

test('a file of another bank is known by its account, which then says how far it is imported', async ({
  page,
  freshApp: { url },
}, testInfo) => {
  const response = await page.request.post(`${url}/api/accounts`, {
    data: { name: 'Puffin', type: 'chequing', institution: 'TD Canada Trust' },
  });
  expect(response.ok()).toBe(true);

  // Its days are so long ago that the bank would not have those after them any more, on any date.
  const last = addDays(today(), -200);
  const text = await readFile('fixtures/imports/ca/td.csv', 'utf8');
  const file = testInfo.outputPath('td.csv');
  const moved = text.replaceAll(/^04\/(\d\d)\/2026/gm, (_, day) =>
    addDays(last, Number(day) - 15).replace(/^(\d+)-(\d+)-(\d+)$/, '$2/$3/$1'),
  );
  await writeFile(file, moved);
  await importInto(page, url, 'Puffin', 'td.csv', file);
  await expect(page.getByText('It looks like a file from TD')).toBeVisible();
  await agreeToAll(page);
  await page.getByRole('button', { name: /^Import 5/ }).click();
  await expect(page.getByRole('heading', { name: 'td.csv', level: 1 })).toBeVisible();

  await page.goto(`${url}/accounts`);
  const reminder = page.getByText(`Not imported since ${formatDate(last)}`);
  await expect(reminder).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await openAccount(page, 'Puffin');
  const details = page.getByRole('region', { name: 'Details' });
  await expect(details).toContainText('Imported through');
  await expect(details.getByRole('note')).toContainText('the last 120 days');
  expect(await overflowOf(page)).toBe(0);

  await details.getByRole('button', { name: 'Dismiss the import reminder of Puffin' }).click();
  await expect(details.getByRole('note')).toHaveCount(0);
  await page.goto(`${url}/accounts`);
  await expect(page.getByRole('link', { name: 'Puffin' }).first()).toBeVisible();
  await expect(reminder).toHaveCount(0);
});

test('what a file does not say is asked, and nothing is saved before', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Wren Chequing at the branch behind the old mill';
  await addAccount(page, url, name);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${url}/settings/import`);
  const lines = ['When,What,How much,Kind', '03/04/2026,LANTERN BOOKS,12.50,Achat'];
  lines.push('05/04/2026,MACAREUX PAY,900.00,Virement', '06/04/2026,GRANITE GYM,45.00,Achat');
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'plain.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) },
  });
  const open = page.getByRole('list', { name: 'Still open' });
  await expect(open).toContainText('Choose an account');
  await open.getByRole('button', { name: 'Choose an account' }).click();
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeFocused();
  await page.getByRole('combobox', { name: 'Account for This file' }).click();
  await page.getByRole('option', { name }).click();

  const card = (text: string) => page.getByRole('region', { name: text });
  const days = card('These dates can be read in more than one way');
  await expect(days).toContainText('Apr 3, 2026Lantern Books');
  await days.getByRole('button', { name: 'This is right' }).click();
  await expect(days).toHaveCount(0);
  const ways = card('Nothing in this file proves which way the money went');
  await expect(ways).toContainText('Apr 3, 2026Lantern Books$12.50 came in');
  await expect(page.getByRole('button', { name: /^Import 3/ })).toBeDisabled();

  // The word says which way, so the owner makes that column count.
  await page.getByRole('button', { name: 'Change this' }).click();
  await pick(page, page.getByRole('combobox', { name: 'What Kind holds' }), 'In or out');
  const words = card('Which way did the money go in rows with these words?');
  await pick(page, words.getByRole('combobox', { name: 'What Achat means' }), 'Money out');
  await pick(page, words.getByRole('combobox', { name: 'What Virement means' }), 'Money in');
  await expect(words).toHaveCount(0);
  await expect(ways).toContainText('Lantern Books$12.50 went out');
  await expect(ways).toContainText('Macareux Pay$900.00 came in');
  expect(await overflowOf(page)).toBe(0);
  await ways.getByRole('button', { name: 'This is right' }).click();
  await expect(open).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'How the file is read' })).toBeFocused();

  await page.getByRole('button', { name: 'Import 3 transactions' }).click();
  await expect(page.getByText('3 added.')).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await page.getByRole('link', { name: 'See them in' }).click();
  await expect(page).toHaveURL(/transactions\?account=[\w-]+&date=2026-04-03\.\.2026-04-06/);
  await expect(page.getByText('Granite Gym')).toBeVisible();
  await expect(page.getByText('3 transactions')).toBeVisible();

  // The next one like it does not say whose it is either, so its account is only suggested.
  await page.goto(`${url}/settings/import`);
  const next = [lines[0], '07/04/2026,LANTERN BOOKS,8.00,Achat', '08/04/2026,PAY,9.00,Virement'];
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'next.csv', mimeType: 'text/csv', buffer: Buffer.from(next.join('\n')) },
  });
  await expect(open).toContainText('Choose an account');
  expect(await overflowOf(page)).toBe(0);
  await page.getByRole('button', { name: `Use ${name}` }).click();
  await expect(open).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Account for This file' })).toBeFocused();
  await page.getByRole('button', { name: 'Import 2 transactions' }).click();
  await expect(page.getByText('2 added.')).toBeVisible();
});

test('a file of two accounts is asked about for each, and names what cannot be read', async ({
  page,
  freshApp: { url },
}) => {
  for (const name of ['Dunlin Chequing', 'Dunlin Savings']) await addAccount(page, url, name);
  await page.goto(`${url}/settings/import`);
  const lines = ['Account,Date,Description,Amount', '00-11,2026-04-03,LANTERN BOOKS,12.50'];
  lines.push('00-22,2026-04-05,MACAREUX PAY,900.00', '00-22,2026-04-06,GRANITE GYM,4 5 each');
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'two.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) },
  });
  const to = (key: string) => page.getByRole('combobox', { name: `Account for Account ${key}` });
  await pick(page, to('00-11'), 'Dunlin Chequing');
  await pick(page, to('00-22'), 'Dunlin Savings');

  const rowOf = (payee: string) => page.locator('[data-row]').filter({ hasText: payee });
  await expect(rowOf('Lantern Books')).toContainText('Dunlin Chequing');
  await expect(rowOf('Macareux Pay')).toContainText('Dunlin Savings');
  expect(await overflowOf(page)).toBe(0);

  const card = (text: string) => page.getByRole('region', { name: text });
  await expect(card('Account 00-11: Nothing in this file')).toContainText('$12.50 came in');
  const second = card('Account 00-22: Nothing in this file');
  await expect(second).toContainText('Macareux Pay$900.00 came in');
  const unread = card('These rows have money in them but cannot be read');
  await expect(unread).toContainText('Line 4Apr 6, 2026GRANITE GYM');
  await second.getByRole('button', { name: 'This is right' }).click();
  await expect(second).toHaveCount(0);
  await expect(card('Account 00-11: Nothing in this file')).toBeVisible();
  await unread.getByRole('button', { name: 'Leave these rows out' }).click();
  await expect(unread).toHaveCount(0);
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 2 transactions' }).click();
  await expect(page.getByText('2 added, 1 not readable.')).toBeVisible();
});

test('what does not fit is said before the import, and ways without a name can be told apart', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Avocet Chequing';
  // The file starts from $1,000.00.
  const data = { name, type: 'chequing', openingBalance: 120_000, openingDate: '2026-03-01' };
  expect((await page.request.post(`${url}/api/accounts`, { data })).ok()).toBe(true);
  await importInto(page, url, name, 'signed.csv');
  await expect(
    page.getByText(
      /held \$5,078\.73 on Mar 16, 2026, says the file\. .* come to \$5,278\.73, a difference of \$200\.00\./,
    ),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Change this' }).click();
  const skipped = page.getByRole('textbox', { name: 'Lines to skip at the top' });
  await skipped.fill('99');
  await skipped.blur();
  await expect(page.getByText('A number from 0 to 7, as the file has 8 lines')).toBeVisible();
  await skipped.fill('0');
  await skipped.blur();
  expect(await overflowOf(page)).toBe(0);
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 7 transactions' }).click();
  await expect(page.getByText('7 added.')).toBeVisible();
  await expect(page.getByText(/your records came to \$5,278\.73, a difference of/)).toBeVisible();
  expect(await overflowOf(page)).toBe(0);
  await balanceIs(page, url, name, '$5,078.73');

  // What the bank posted later that day explains all of its new balance.
  const signed = await readFile('fixtures/imports/signed.csv', 'utf8');
  const evening = `${signed.trimEnd()}\n2026-03-16,GRANITE GYM,-40.00,5038.73\n`;
  await openAccount(page, name);
  await page.getByRole('link', { name: 'Import' }).last().click();
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'evening.csv', mimeType: 'text/csv', buffer: Buffer.from(evening) },
  });
  await expect(
    page.getByText(/held \$5,038\.73 on .* your records come to the same\./),
  ).toBeVisible();

  const lines = ['When,What,How much', '2026-04-03,LANTERN BOOKS,-12.50'];
  lines.push(`${addDays(today(), 500)},GRANITE GYM,-45.00`);
  await page.goto(`${url}/accounts`);
  await openAccount(page, name);
  await page.getByRole('link', { name: 'Import' }).last().click();
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) },
  });
  await expect(page.getByText('1 row that comes in has a day more than a year')).toBeVisible();
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 2 transactions' }).click();
  await expect(page.getByText('2 added.')).toBeVisible();

  await importInto(page, url, name, 'signed.csv');
  await page.goto(`${url}/settings/import`);
  await page.getByRole('button', { name: 'Throw away signed.csv' }).click();
  const thrown = page.getByRole('alertdialog', { name: 'Throw away signed.csv?' });
  await thrown.getByRole('button', { name: 'Throw away' }).click();
  await expect(thrown).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Throw away signed.csv' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Earlier imports' })).toBeFocused();

  for (const file of ['signed.csv', 'other.csv']) {
    const way = new RegExp(`^Forget ${file} · ${name} · CSV · saved on `);
    await expect(page.getByRole('button', { name: way })).toBeVisible();
  }
  expect(await overflowOf(page)).toBe(0);
  await page.getByRole('button', { name: 'Undo other.csv' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Undo other.csv?' })).toContainText(
    '2 transactions will be removed. The saved way to read files like this one will be forgotten.',
  );
});

test('a file whose amounts are in US dollars needs an account in them', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Heron Chequing';
  await addAccount(page, url, name);
  const data = { name: 'Heron Dollars', type: 'chequing', currency: 'USD' };
  expect((await page.request.post(`${url}/api/accounts`, { data })).ok()).toBe(true);
  await page.goto(`${url}/accounts`);
  await openAccount(page, name);
  await page.getByRole('link', { name: 'Import' }).last().click();
  await expect(page.getByRole('combobox', { name: 'Account' })).toContainText(name);
  const lines = ['Date,Description,Amount', '2026-04-03,LANTERN BOOKS,USD -12.50'];
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'dollars.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) },
  });
  await expect(page.getByText('USD · 1 row')).toBeVisible();
  const account = page.getByRole('combobox', { name: 'Account for This file' });
  await expect(account).toContainText('Choose an account');
  await account.click();
  await expect(page.getByRole('option', { name })).toHaveCount(0);
  await page.getByRole('option', { name: 'Heron Dollars' }).click();
  await agreeToAll(page);
  await page.getByRole('button', { name: 'Import 1 transaction' }).click();
  await expect(page.getByText('1 added.')).toBeVisible();
  await balanceIs(page, url, 'Heron Dollars', '12.50');
});

test('the rows of a long file come as they are scrolled to, and follow a change', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Curlew Chequing';
  await addAccount(page, url, name);
  const day = (index: number) => new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
  // Letters, because numbers are left out of a payee.
  const shop = (index: number) =>
    `Kiosk ${[...String(index)].map((digit) => 'abcdefghij'[Number(digit)]).join('')}`;
  const lines = Array.from({ length: 450 }, (_, i) => `${day(i)},${shop(i)},-1.00`);
  await page.goto(`${url}/settings/import`);
  await page.getByLabel('Statement file').setInputFiles({
    ...{ name: 'long.csv', mimeType: 'text/csv' },
    buffer: Buffer.from(['Date,Description,Amount', ...lines].join('\n')),
  });
  await page.getByRole('combobox', { name: 'Account for This file' }).click();
  await page.getByRole('option', { name }).click();
  const table = page.getByRole('grid', { name: 'Rows of the file' });
  await expect(table.getByText('Kiosk a', { exact: true })).toBeVisible();
  const bottom = () =>
    table.evaluate((grid) => {
      let box: Element | null = grid;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      if (box) box.scrollTop = box.scrollHeight;
    });
  await expect(async () => {
    await bottom();
    await expect(table.getByText('Kiosk eej', { exact: true })).toBeVisible({ timeout: 200 });
  }).toPass();
  await table.getByRole('combobox', { name: 'What to do with Kiosk eej' }).click();
  await page.getByRole('option', { name: 'Leave out' }).click();
  await expect(total(page, 'Left out')).toHaveText('1');
  await expect(table.getByRole('combobox', { name: 'What to do with Kiosk eej' })).toContainText(
    'Leave out',
  );
});

test('an import can be made and undone with the keyboard alone', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Plover Chequing';
  await addAccount(page, url, name);
  await page.goto(`${url}/accounts`);
  await openAccount(page, name);
  await page.getByRole('link', { name: 'Import' }).last().click();
  await expect(page.getByRole('combobox', { name: 'Account' })).toContainText(name);

  const press = async (role: 'button' | 'combobox', label: string, key = 'Enter') => {
    const target = page.getByRole(role, { name: label });
    for (let tabs = 0; tabs < 80; tabs++) {
      if (await target.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
    await page.keyboard.press(key);
  };
  const chooser = page.waitForEvent('filechooser');
  await press('button', 'Choose a file');
  await (await chooser).setFiles('fixtures/imports/decimal-comma.csv');
  await expect(page.getByRole('heading', { name: 'decimal-comma.csv', level: 1 })).toBeVisible();
  await expect(page.locator('#settings-content')).toBeFocused();

  await expect(page.getByRole('button', { name: 'This is right' })).toBeEnabled();
  await press('button', 'This is right');
  await expect(page.getByRole('heading', { name: 'How the file is read' })).toBeFocused();
  await press('button', 'Add Sorties > Cafés as a new category');
  await expect(page.getByRole('button', { name: 'Do not add Sorties > Cafés' })).toBeFocused();
  await press('combobox', 'What to do with Dépôt Paie Macareux');
  await expect(page.getByRole('option', { name: 'Add' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'Leave out' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(total(page, 'Left out')).toHaveText('1');
  await press('button', 'Import 2 transactions');
  await expect(page.getByText('2 added, 1 left out.')).toBeVisible();
  await expect(page.getByRole('main').last()).toBeFocused();
  await press('button', 'Undo…');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await press('button', 'Undo import');
  await expect(page.getByText('What it added is gone')).toBeVisible();
  await expect(page.getByRole('main').last()).toBeFocused();
});

test('the list of earlier imports is one Tab stop, and its keys reach every action', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Curlew Chequing';
  await addAccount(page, url, name);
  await importInto(page, url, name, 'pending.csv');
  await agreeToAll(page);
  await page.getByRole('button', { name: /^Import 3/ }).click();
  await expect(page.getByText('3 added.')).toBeVisible();
  await importInto(page, url, name, 'signed.csv');

  await page.goto(`${url}/settings/import`);
  const table = page.getByRole('grid', { name: 'Earlier imports' });
  const row = (file: string) => table.locator('tr[data-row]').filter({ hasText: file });
  await expect(row('pending.csv')).toBeVisible();
  await page.getByRole('button', { name: 'Choose a file' }).focus();
  await tabTo(page, table);
  await expect(row('signed.csv')).toHaveAttribute('data-active');
  await page.keyboard.press('ArrowDown');
  await expect(row('pending.csv')).toHaveAttribute('data-active');
  await page.keyboard.press('Tab');
  expect(await table.evaluate((element) => element.contains(document.activeElement))).toBe(false);
  await page.keyboard.press('Shift+Tab');
  await expect(table).toBeFocused();
  await expect(row('pending.csv'), 'remembered').toHaveAttribute('data-active');

  await page.keyboard.press('u');
  await expect(page.getByRole('alertdialog', { name: 'Undo pending.csv?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(table).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('t');
  await expect(page.getByRole('alertdialog', { name: 'Throw away signed.csv?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(table).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'pending.csv', level: 1 })).toBeVisible();

  await page.goBack();
  await tabTo(page, table);
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'signed.csv', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /^Throw away/ }).press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Throw away' }).press('Enter');
  await expect(row('pending.csv')).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.locator('#settings-content')).toBeFocused();
});

test('undoing an import asks about a transaction in the bin that has a note', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Plover Chequing';
  const accountId = await addAccount(page, url, name);
  await importInto(page, url, name, 'pending.csv');
  await agreeToAll(page);
  await page.getByRole('button', { name: /^Import 3/ }).click();
  await expect(page.getByText('3 added.')).toBeVisible();
  const list = await page.request.get(`${url}/api/transactions?account=${accountId}`);
  const { items } = (await list.json()) as { items: { id: string }[] };
  expect(items).toHaveLength(3);
  const [noted, plain] = items.map(({ id }) => id) as [string, string];
  const api = `${url}/api/transactions`;
  const notes = { data: { notes: 'For the trip' } };
  expect((await page.request.patch(`${api}/${noted}`, notes)).ok()).toBe(true);
  for (const id of [noted, plain]) {
    expect((await page.request.delete(`${api}/${id}`)).ok()).toBe(true);
  }

  await page.goto(`${url}/settings/import`);
  await page.getByRole('button', { name: 'Undo pending.csv' }).click();
  const question = page.getByRole('alertdialog', { name: 'Undo pending.csv?' });
  await expect(question).toContainText('2 transactions will be removed.');
  await expect(question).toContainText('You have changed 1 transaction of this import since.');
  await question.getByRole('button', { name: 'Undo import' }).click();
  await expect(question).toHaveCount(0);
  const bin = await (await page.request.get(`${api}/deleted`)).json();
  expect(bin, 'only the one with the note is still there').toMatchObject([{ id: noted }]);
});

test('an earlier import leads to the later one that has to be undone first', async ({
  page,
  freshApp: { url },
}) => {
  const name = 'Teal Chequing';
  await addAccount(page, url, name);
  await importInto(page, url, name, 'pending.csv');
  await agreeToAll(page);
  await page.getByRole('button', { name: /^Import 3/ }).click();
  await expect(page.getByText('3 added.')).toBeVisible();
  await importInto(page, url, name, 'pending-posted.csv');
  await page.getByRole('button', { name: /^Import \d/ }).click();
  await expect(page.getByText(/matched/)).toBeVisible();

  await page.goto(`${url}/settings/import`);
  await page.getByRole('link', { name: 'pending.csv' }).click();
  await page.getByRole('button', { name: 'Undo…' }).click();
  await page.getByRole('button', { name: 'Open that import' }).click();
  await expect(page.getByRole('heading', { name: 'pending-posted.csv', level: 1 })).toBeVisible();
  await expect(page.locator('#settings-content')).toBeFocused();
});

test('a file that cannot be read says so and leaves nothing behind', async ({
  page,
  freshApp: { url },
  consoleErrors,
}) => {
  await page.goto(`${url}/settings/import`);
  await page.getByLabel('Statement file').setInputFiles({
    name: 'broken.ofx',
    mimeType: 'application/x-ofx',
    buffer: Buffer.from([0, 1, 2, 3, 255, 0, 7]),
  });
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('Nothing imported yet')).toBeVisible();
  // The browser itself logs the refused request.
  expect(consoleErrors.splice(0)).toHaveLength(1);
});
