import type { Locator, Page } from '@playwright/test';
import { quiet } from './quiet';
import { expect, test } from './test';

// A key that scrolls a long form does so at once. While it still moved, a click on a control would miss
// it, and one beside the dialog takes the focus out of it.
test.use({ launchOptions: { args: ['--disable-smooth-scrolling'] } });

/** Opens a picker, searches and takes the first match. */
async function choose(page: Page, form: Locator, label: string, query: string) {
  await form.getByRole('combobox', { name: new RegExp(`^${label}`) }).press('Enter');
  await page.getByRole('combobox', { name: /^Search: / }).fill(query);
  await expect(page.getByRole('option').first()).toHaveAttribute('data-highlighted');
  await page.keyboard.press('Enter');
}

interface Case {
  name: string;
  path: string;
  open: (page: Page) => Promise<void>;
  fill: (page: Page, form: Locator) => Promise<void>;
  submit: string;
  /** The request that stores it. */
  sends: RegExp;
}

const press = (name: string) => (page: Page) =>
  page.getByRole('button', { name, exact: true }).first().click();
const named = async (_: Page, form: Locator) =>
  form.getByLabel('Name', { exact: true }).fill('Mossy Kettle');

/** Searches for a transaction to link, and chooses the first. */
async function found(_: Page, form: Locator) {
  await form.getByRole('searchbox').fill('walrus');
  // The rows of before stay until the answer is here.
  await expect(form.getByRole('radio', { name: /^(?!.*walrus)/i })).toHaveCount(0);
  await expect(form.getByRole('radio').nth(1)).toBeVisible();
  await form.getByRole('radio').first().check({ force: true });
}

const cases: Case[] = [
  {
    ...{ name: 'an account', path: '/accounts', open: press('Add account'), fill: named },
    ...{ submit: 'Add account', sends: /^POST \/api\/accounts$/ },
  },
  {
    ...{ name: 'a category', path: '/settings/categories', open: press('Add category') },
    ...{ fill: named, submit: 'Add category', sends: /^POST \/api\/categories$/ },
  },
  {
    ...{ name: 'a tag', path: '/settings/tags', open: press('Add tag'), fill: named },
    ...{ submit: 'Add tag', sends: /^POST \/api\/tags$/ },
  },
  {
    ...{ name: 'a payee', path: '/settings/payees' },
    async open(page) {
      await page.getByRole('searchbox').fill('Iron Radish Gym');
      await page.getByRole('button', { name: 'Actions for Iron Radish Gym', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Edit…', exact: true }).click();
    },
    ...{ fill: named, submit: 'Save', sends: /^PATCH \/api\/payees\/[^/]+$/ },
  },
  {
    ...{ name: 'a transaction', path: '/transactions', open: press('Add transaction') },
    async fill(page, form) {
      await form.getByLabel('Amount', { exact: true }).fill('24.95');
      await choose(page, form, 'Account', 'everyday');
    },
    ...{ submit: 'Add transaction', sends: /^POST \/api\/transactions$/ },
  },
  {
    ...{ name: 'a rule', path: '/settings/rules', open: press('Add rule') },
    async fill(page, form) {
      await form.getByLabel('Text', { exact: true }).fill('mossy kettle');
      await choose(page, form, 'Category', 'groc');
    },
    ...{ submit: 'Save', sends: /^POST \/api\/rules$/ },
  },
  {
    ...{ name: 'a tracker', path: '/trackers', open: press('Add tracker') },
    async fill(page, form) {
      await named(page, form);
      await choose(page, form, 'Categories', 'groc');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('option')).toHaveCount(0);
    },
    ...{ submit: 'Add tracker', sends: /^POST \/api\/trackers$/ },
  },
  {
    ...{ name: 'the link of a payment', path: '/recurring' },
    async open(page) {
      const actions = page.getByRole('button', { name: /^Actions for Tin Parsnip Internet/ });
      await actions.first().click();
      await page.getByRole('menuitem', { name: 'Link a transaction…', exact: true }).click();
    },
    ...{ fill: found, submit: 'Link', sends: /^POST \/api\/recurring\/.+\/link$/ },
  },
  {
    ...{ name: 'the link of a refund', path: '/calendar/refunds' },
    async open(page) {
      await page
        .getByRole('button', { name: /^Link the transaction of / })
        .first()
        .click();
    },
    ...{ fill: found, submit: 'Link', sends: /^POST \/api\/refunds\/.+\/link$/ },
  },
];

for (const { name, path, open, fill, submit, sends } of cases) {
  test(`two presses in one moment send ${name} once`, async ({ page, freshApp }) => {
    const sent: string[] = [];
    page.on('request', (request) =>
      sent.push(`${request.method()} ${new URL(request.url()).pathname}`),
    );
    await page.goto(`${freshApp.url}${path}`);
    await open(page);
    const form = page.getByRole('dialog');
    await fill(page, form);
    const button = form.getByRole('button', { name: submit, exact: true });
    await expect(button).toBeEnabled();
    await button.evaluate((element: HTMLButtonElement) => {
      element.click();
      element.click();
    });
    await expect(form).toHaveCount(0);
    await quiet(page);
    expect(sent.filter((each) => sends.test(each))).toHaveLength(1);
  });
}

const controls = 'input, textarea, button, label, [role=switch], [role=checkbox], [role=combobox]';

/** The tiles of one group after its first three. An icon picker has a hundred, which takes too long. */
const alike = 'label:has(input[type=radio]):nth-of-type(n+4)';

/** What each control of the form holds. */
const heldIn = (fields: Locator) =>
  fields.locator(controls).evaluateAll((all) =>
    all.map((control) => {
      const { value, checked } = control as HTMLInputElement;
      return [value, checked, control.ariaChecked, control.ariaExpanded, control.textContent];
    }),
  );

for (const { name, path, open, fill, submit, sends } of cases) {
  test(`nothing can be changed in the form of ${name} while it is saved`, async ({
    page,
    consoleErrors,
  }) => {
    const answer = Promise.withResolvers<void>();
    await page.route('**/api/**', async (route) => {
      const request = route.request();
      if (!sends.test(`${request.method()} ${new URL(request.url()).pathname}`)) {
        return route.fallback();
      }
      await answer.promise;
      await route.fulfill({
        status: 422,
        json: { error: { code: 'refused', message: 'Not like that' } },
      });
    });
    // The save is intercepted and refused, so this case never changes the worker's records.
    await page.goto(path);
    await open(page);
    const form = page.getByRole('dialog');
    await fill(page, form);
    await form.getByRole('button', { name: submit, exact: true }).click();
    const fields = form.locator('input:visible, textarea:visible');
    for (const field of await fields.all()) await expect(field).toBeDisabled();
    const button = form.getByRole('button', { name: 'Saving…' });
    await expect(button).toBeFocused();
    const locked = form.locator('fieldset').first();
    const before = await heldIn(locked);
    expect(before).not.toEqual([]);
    // The hidden input of a switch lies in a corner of the page, so a click there misses the form.
    for (const control of await locked
      .locator(controls)
      .and(page.locator(`:not([aria-hidden], ${alike}, ${alike} *)`))
      .all()) {
      await control.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      const box = await control.boundingBox();
      if (box) {
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        // Locked fields let a click through to what is around them. Anywhere else it would check nothing.
        const isOnFields = await locked.evaluate(
          (element, at) => document.elementFromPoint(at.x, at.y) === element.parentElement,
          { x, y },
        );
        expect(isOnFields, `the click at ${x}, ${y} is on the fields`).toBe(true);
        await page.mouse.click(x, y);
      }
      // Each by itself: a second one would turn a switch back.
      expect(await heldIn(locked)).toEqual(before);
      await control.evaluate((element) => element.focus());
      await page.keyboard.press('Space');
      expect(await heldIn(locked)).toEqual(before);
      await page.keyboard.press('ArrowDown');
      expect(await heldIn(locked)).toEqual(before);
    }
    await expect(page.getByRole('option')).toHaveCount(0);
    expect(await form.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    await button.focus();
    // What the server refuses can be put right.
    answer.resolve();
    await expect(form.getByText('Not like that')).toBeVisible();
    await expect(fields.first()).toBeEnabled();
    await expect(form.getByRole('button', { name: submit, exact: true })).toBeFocused();
    expect(consoleErrors.splice(0)).toEqual([expect.stringContaining('a status of 422')]);
  });
}
