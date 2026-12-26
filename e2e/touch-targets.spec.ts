import type { Page } from '@playwright/test';
import { addressOf, appPages, settle, uploadStatement } from './pages';
import { expectNoSidewaysScroll, register } from './register';
import { expect, test } from './test';

// What a finger reaches: not the size a control is drawn at, but the area that answers a tap.

/** The least for any control, as WCAG 2.5.8 has it. */
const LEAST = 24;
/** For buttons, fields and choices, which are what a page is worked with. */
const MAIN = 40;

interface TapArea {
  /** What it is and what it is called. */
  control: string;
  isMain: boolean;
  width: number;
  height: number;
  /** Another control that answers a tap within the edges of this one. */
  taker: string | null;
}

/** Every control that can be seen in `area`, with how far from its middle a tap still finds it. */
const tapAreas = (page: Page, area = 'body') =>
  page.locator(area).evaluateAll((roots) => {
    const controls =
      'a[href], button, input, textarea, summary, [role=switch], [role=checkbox], [role=tab], [role^=menuitem], [role=option], [role=combobox]';
    const main =
      '[data-slot=button], input, textarea, [role=switch], [role=checkbox], [role=tab], [role^=menuitem], [role=option], [role=combobox]';
    const describe = (element: Element) =>
      `${element.role ?? element.tagName.toLowerCase()} "${(element.ariaLabel ?? element.textContent ?? '').trim()}"`;

    /** The control that a tap here is for: the one under it, or the one its label belongs to. */
    function controlAt(x: number, y: number): Element | null {
      const hit = document.elementFromPoint(x, y);
      const control = hit?.closest(controls);
      if (control) return control;
      const label = hit?.closest('label');
      // The input of a switch or a checkbox is hidden beside the element that is drawn for it.
      const drawn = label?.control?.parentElement?.querySelector(':scope > [role]');
      return (
        label?.querySelector('[role=switch], [role=checkbox]') ?? drawn ?? label?.control ?? null
      );
    }

    return roots
      .flatMap((root) => [...root.querySelectorAll<HTMLElement>(controls)])
      .flatMap((control): TapArea[] => {
        // Switched off, or only there for screen readers and the keyboard.
        const isUsable = control.matches(':not(:disabled, [data-disabled], [aria-hidden=true] *)');
        const isHidden = control.closest('.sr-only, [aria-hidden=true], [inert]');
        if (!isUsable || isHidden || !control.checkVisibility()) return [];
        control.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        const { left, top, width, height } = control.getBoundingClientRect();
        if (width <= 1 || height <= 1) return [];
        const [x, y] = [left + width / 2, top + height / 2];
        const reach = (dx: number, dy: number) => {
          let far = 0;
          while (far < 50 && controlAt(x + dx * far, y + dy * far) === control) far += 0.5;
          return far;
        };
        const taker = [
          controlAt(x, y),
          controlAt(left + 2, y),
          controlAt(left + width - 2, y),
          controlAt(x, top + 2),
          controlAt(x, top + height - 2),
        ].find((other) => other && other !== control);
        return [
          {
            control: describe(control),
            // The heading of a table is lower than its rows.
            isMain: control.matches(main) && !control.closest('thead'),
            width: reach(-1, 0) + reach(1, 0),
            height: reach(0, -1) + reach(0, 1),
            taker: taker ? describe(taker) : null,
          },
        ];
      });
  });

/** The controls that are too small for a finger, or that lose a part of themselves to another. */
async function tooSmall(page: Page, area?: string) {
  const areas = await tapAreas(page, area);
  expect(areas.length, 'there are controls to measure').toBeGreaterThan(0);
  return areas
    .filter(
      ({ width, height, isMain, taker }) =>
        // Half a pixel is what the steps of the measuring lose.
        taker || width < LEAST || height < (isMain ? MAIN - 1 : LEAST),
    )
    .map(
      ({ control, width, height, taker }) =>
        `${control}: ${width}×${height}${taker ? `, partly under ${taker}` : ''}`,
    );
}

const isPhone = () => test.info().project.name === 'phone';

test('every control of every page is large enough for a finger', async ({ page, freshApp }) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  test.slow();
  await uploadStatement(page, freshApp.url);
  for (const appPage of appPages()) {
    const { path } = addressOf(appPage, freshApp.databasePath);
    await page.goto(freshApp.url + path);
    await settle(page);
    expect.soft(await tooSmall(page), path).toEqual([]);
  }
});

/** Waits for what fades or slides in, which would be measured on its way. */
const standStill = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map(({ finished }) => finished)));

async function expectLargeEnough(page: Page, what: string, area = 'body') {
  await expect(page.locator(area).last()).toBeVisible();
  await standStill(page);
  expect.soft(await tooSmall(page, area), what).toEqual([]);
}

test('the register is large enough for a finger with rows selected, filters and menus', async ({
  page,
}) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  test.slow();
  await page.goto('/transactions');
  await settle(page);
  const close = async (what: string) => {
    await page.keyboard.press('Escape');
    await expect(page.locator(what)).toBeHidden();
  };

  await page.getByRole('button', { name: /^To review/ }).click();
  await expect(page.getByRole('button', { name: /^Remove .*To review$/ })).toBeVisible();
  await register(page).getByRole('checkbox').nth(1).click();
  await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible();
  await expectLargeEnough(page, 'a filter and the bar of the selected rows');

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expectLargeEnough(page, 'the menu of the selected rows', '[role=menu]');
  await close('[role=menu]');
  await page.getByRole('combobox', { name: 'Sort by' }).click();
  await expectLargeEnough(page, 'the options of a select', '[role=listbox]');
  await close('[role=listbox]');
  await page.getByRole('button', { name: 'Filters' }).click();
  await expectLargeEnough(page, 'the filters', '[role=dialog]');
  await page.getByRole('button', { name: /^Dates?: / }).click();
  await expectLargeEnough(page, 'the choice of dates', '[data-slot=popover-content]');
});

/** What the buttons at the top of the pages open. */
const forms: [path: string, button: string][] = [
  ['/', 'Arrange cards'],
  ['/accounts', 'Add account'],
  ['/calendar/refunds', 'Add refund'],
  ['/goals', 'Add goal'],
  ['/plan', 'Plan spending'],
  ['/recurring', 'Add recurring'],
  ['/reports', 'Save…'],
  ['/trackers', 'Add tracker'],
  ['/transactions', 'Add transaction'],
  ['/settings/categories', 'Add category'],
  ['/settings/connections', 'Connect a bank'],
  ['/settings/rules', 'Add rule'],
  ['/settings/rules', 'Add from templates…'],
];

test('every form is large enough for a finger', async ({ page }) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  test.slow();
  for (const [path, button] of forms) {
    await page.goto(path);
    await settle(page);
    await page.getByRole('button', { name: button, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('status').filter({ hasText: /loading/i })).toHaveCount(0);
    await expectLargeEnough(page, `${path}: ${button}`, '[role=dialog]');
    await expectNoSidewaysScroll(page, dialog);
  }
});

test('the menu of the app is large enough for a finger', async ({ page }) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  await page.goto('/goals');
  await settle(page);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expectLargeEnough(page, 'the menu', '[role=dialog]');
});

test('tables and the sidebar are large enough for a finger on a tablet', async ({ page }) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  test.slow();
  await page.setViewportSize({ width: 1024, height: 768 });
  const paths = ['/transactions', '/settings/rules', '/settings/payees', '/recurring', '/spending'];
  for (const path of [...paths, '/net-worth', '/calendar?view=month', '/reports']) {
    await page.goto(path);
    await settle(page);
    await expectLargeEnough(page, path);
  }
});

test('the days of a calendar are large enough for a finger', async ({ page }) => {
  test.skip(!isPhone(), 'A mouse needs no more than it can see.');
  await page.goto('/transactions');
  await settle(page);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await page.getByRole('button', { name: 'Open the calendar' }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await expectLargeEnough(page, 'the calendar', '[data-slot=calendar]');
  await expect(page.locator('[data-slot=popover-content]')).toBeInViewport({ ratio: 1 });
});

test('a mouse keeps the smaller look', async ({ page }) => {
  test.skip(isPhone(), 'A phone has no mouse.');
  await page.goto('/transactions');
  await settle(page);
  const heights = async (names: string[]) =>
    Promise.all(
      names.map(async (name) => (await page.getByRole('button', { name }).boundingBox())?.height),
    );
  expect(await heights(['Add transaction', 'Filters', 'How to search'])).toEqual([32, 32, 24]);
});
