import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { addressOf, appPages, settle, standStill, uploadStatement } from './pages';
import { expectNoSidewaysScroll, register } from './register';
import { desktopOnly, expect, phoneOnly, test } from './test';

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
  /** Where it is lowest, also at its ends. */
  height: number;
  /** How wide it is drawn: the frame of a table, for example, can cut some of it off. */
  drawnWidth: number;
  /** Another control that answers a tap within the edges of this one. */
  taker: string | null;
}

/**
 * Every control that can be seen in `area`, with how far from its middle a tap still finds it, up to
 * what is enough for any of them.
 */
const tapAreas = (page: Page, area = 'body') =>
  page.locator(area).evaluateAll((roots, enough) => {
    const controls =
      'a[href], button, input, textarea, summary, [role=switch], [role=checkbox], [role=tab], [role^=menuitem], [role=option], [role=combobox]';
    const main =
      '[data-slot=button], a[class*="group/button"], [data-button], input, textarea, [role=switch], [role=checkbox], [role=tab], [role^=menuitem], [role=option], [role=combobox]';
    const describe = (element: Element) =>
      `${element.role ?? element.tagName.toLowerCase()} "${(element.ariaLabel ?? element.textContent ?? '').trim()}"`;

    const known = new Map<Element | null, Element | null>();
    /** The control that a tap here is for. */
    function controlAt(x: number, y: number): Element | null {
      const hit = document.elementFromPoint(x, y);
      if (!known.has(hit)) known.set(hit, controlOf(hit));
      return known.get(hit) ?? null;
    }

    /** The control that an element is a part of, or the one its label belongs to. */
    function controlOf(hit: Element | null): Element | null {
      const control = hit?.closest(controls);
      if (control) return control;
      const label = hit?.closest('label');
      // The input of a switch or a checkbox is hidden beside the element that is drawn for it.
      const drawn = label?.control?.parentElement?.querySelector(':scope > [role]');
      return (
        label?.querySelector('[role=switch], [role=checkbox]') ?? drawn ?? label?.control ?? null
      );
    }

    /** Points just within the edges of a control, less those that its round corners cut off. */
    function* edgeOf(control: Element) {
      // Text that wraps has a box for each line.
      for (const { left, top, width, height } of control.getClientRects()) {
        const radius = roundness(control, width, height);
        const past = (at: number, size: number) => Math.max(radius - at, at - size + radius, 0);
        const steps = (size: number) =>
          Array.from({ length: Math.ceil((size - 4) / 4) }, (_, step) => 2 + step * 4);
        for (const [x, y] of [
          ...[...steps(width), width - 2].flatMap(
            (x) =>
              [
                [x, 2],
                [x, height - 2],
              ] as const,
          ),
          ...steps(height).flatMap(
            (y) =>
              [
                [2, y],
                [width - 2, y],
              ] as const,
          ),
        ])
          if (Math.hypot(past(x, width), past(y, height)) <= Math.max(radius - 1, 0))
            yield [left + x, top + y] as const;
      }
    }
    const roundness = (control: Element, width: number, height: number) =>
      Math.min(
        Number.parseFloat(getComputedStyle(control).borderTopLeftRadius) || 0,
        width / 2,
        height / 2,
      );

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
        /** How far a tap still finds it from here, to half a pixel. It looks no further than `most`. */
        const reach = (x: number, y: number, dx: number, dy: number, most: number) => {
          const isFound = (far: number) => controlAt(x + dx * far, y + dy * far) === control;
          let far = 0;
          while (far < most && isFound(far)) far += 1;
          return far === 0 || far >= most || isFound(far - 0.5) ? far : far - 0.5;
        };
        /** From one side to the other. Once it is enough for any control, the rest is not looked at. */
        const across = (x: number, y: number, dx: number, dy: number) => {
          const back = reach(x, y, -dx, -dy, enough);
          return back + reach(x, y, dx, dy, enough - back);
        };
        const heightAt = (x: number) => across(x, y, 0, 1);
        const places = [x];
        // Not at the very ends, which can be round. The middle of text that wraps can be beside it.
        if (control.getClientRects().length === 1) {
          const inside = roundness(control, width, height) + 12;
          for (let at = left + inside; at <= left + width - inside; at += 4) places.push(at);
        }
        const taker = [...edgeOf(control)]
          .map((point) => controlAt(...point))
          .find((other) => other && other !== control);
        return [
          {
            control: describe(control),
            // The heading of a table is lower than its rows.
            isMain: control.matches(main) && !control.closest('thead'),
            width: across(x, y, 1, 0),
            height: Math.min(...places.map(heightAt)),
            drawnWidth: width,
            taker: taker ? describe(taker) : null,
          },
        ];
      });
  }, MAIN);

/** The controls that are too small for a finger, or that lose a part of themselves to another. */
async function tooSmall(page: Page, area?: string) {
  const areas = await tapAreas(page, area);
  expect(areas.length, 'there are controls to measure').toBeGreaterThan(0);
  return areas
    .filter(
      ({ width, height, drawnWidth, isMain, taker }) =>
        // Half a pixel is what the steps of the measuring lose.
        taker ||
        width < (isMain ? Math.max(LEAST, Math.min(drawnWidth, MAIN) - 1) : LEAST) ||
        height < (isMain ? MAIN - 1 : LEAST),
    )
    .map(
      ({ control, width, height, taker }) =>
        `${control}: ${width}×${height}${taker ? `, partly under ${taker}` : ''}`,
    );
}

/** The charts whose drawing opens something, and whether a button does as well: a mark can be too small. */
const chartsThatOpen = (page: Page) =>
  page.locator('figure[data-opens]').evaluateAll((figures) =>
    figures.map((figure) => ({
      name: figure.ariaLabel,
      hasButton: figure.querySelector('table button, ul button') !== null,
    })),
  );

test(
  'every control of every page is large enough for a finger',
  phoneOnly,
  async ({ page, freshApp }) => {
    // It goes through every page, on a machine that may be slow.
    test.setTimeout(240_000);
    await uploadStatement(page, freshApp.url);
    let count = 0;
    for (const appPage of appPages()) {
      const { path } = addressOf(appPage, freshApp.databasePath);
      await page.goto(freshApp.url + path);
      await settle(page);
      expect.soft(await tooSmall(page), path).toEqual([]);
      const charts = await chartsThatOpen(page);
      count += charts.length;
      expect
        .soft(
          charts.filter(({ hasButton }) => !hasButton),
          `charts of ${path}`,
        )
        .toEqual([]);
    }
    expect(count, 'there are charts that open something').toBeGreaterThan(5);
  },
);

async function expectLargeEnough(page: Page, what: string, area = 'body') {
  await expect(page.locator(area).last()).toBeVisible();
  await standStill(page);
  expect.soft(await tooSmall(page, area), what).toEqual([]);
}

test(
  'the register is large enough for a finger with rows selected, filters and menus',
  phoneOnly,
  async ({ page }) => {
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
  },
);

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

test('every form is large enough for a finger', phoneOnly, async ({ page }) => {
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

test(
  'what a message offers is large enough for a finger',
  phoneOnly,
  async ({ page, freshApp }) => {
    await page.goto(`${freshApp.url}/transactions`);
    await register(page).getByRole('checkbox').nth(1).click();
    await page.getByRole('button', { name: 'Mark reviewed' }).click();
    await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await expectLargeEnough(page, 'a message', '[data-sonner-toast]');
  },
);

test('the menu of the app is large enough for a finger', phoneOnly, async ({ page }) => {
  await page.goto('/goals');
  await settle(page);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expectLargeEnough(page, 'the menu', '[role=dialog]');
});

/** Measuring a long page takes many seconds, so each has a test and a time limit of its own. */
function expectPageLargeEnough(path: string, width: number, height: number) {
  test(
    `${path} is large enough for a finger at a width of ${width}`,
    phoneOnly,
    async ({ page }) => {
      test.slow();
      await page.setViewportSize({ width, height });
      await page.goto(path);
      await settle(page);
      await expectLargeEnough(page, path);
    },
  );
}

// A tablet has tables and the sidebar.
for (const path of [
  '/transactions',
  '/accounts',
  '/settings/rules',
  '/settings/payees',
  '/recurring',
  '/spending',
  '/net-worth',
  '/calendar?view=month',
  '/reports',
])
  expectPageLargeEnough(path, 1024, 768);

// Between a phone and a tablet there are tables too, and no sidebar.
for (const path of ['/transactions', '/accounts', '/settings/rules', '/settings/payees'])
  expectPageLargeEnough(path, 700, 900);

test('the sidebar is large enough for a finger on a tablet', phoneOnly, async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/reports');
  await settle(page);
  // A link counts as text above, but in the sidebar it is what a page is worked with.
  const links = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
  const lowest = () =>
    links.evaluateAll((all) => Math.min(...all.map((link) => link.getBoundingClientRect().height)));
  expect.soft(await lowest(), 'with the names').toBeGreaterThanOrEqual(MAIN);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  expect.soft(await lowest(), 'with the icons alone').toBeGreaterThanOrEqual(MAIN);
});

test(
  'the choice when an import is undone is large enough for a finger',
  phoneOnly,
  async ({ page, freshApp }) => {
    const send = async (path: string, options: Parameters<typeof page.request.post>[1]) => {
      const response = await page.request.post(`${freshApp.url}/api/${path}`, options);
      expect(response.ok()).toBe(true);
      return (await response.json()) as { id: string };
    };
    const { id: accountId } = await send('accounts', { data: { name: 'Heron', type: 'chequing' } });
    const file = {
      ...{ name: 'bank-sgml.ofx', mimeType: 'application/x-ofx' },
      buffer: readFileSync('fixtures/imports/bank-sgml.ofx'),
    };
    const { id } = await send('imports', { multipart: { accountId, file } });
    await page.goto(`${freshApp.url}/settings/import/${id}`);
    await page.getByRole('button', { name: 'Import 4 transactions' }).click();
    await expect(page.getByText('4 added.')).toBeVisible();
    // It only asks about transactions that were changed since.
    await page.route('**/api/imports/*/undo', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), edited: 1 } });
    });
    // From this width on, only the finger makes a choice this high.
    for (const width of [1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${freshApp.url}/settings/import`);
      await page.getByRole('button', { name: 'Undo bank-sgml.ofx' }).click();
      const choice = page.getByRole('group', { name: 'Transactions you have changed' });
      await expect(choice.getByRole('radio')).toHaveCount(2);
      await expectLargeEnough(page, `at ${width}`, '[role=alertdialog]');
    }
  },
);

test('the days of a calendar are large enough for a finger', phoneOnly, async ({ page }) => {
  await page.goto('/transactions');
  await settle(page);
  await page.getByRole('button', { name: 'Add transaction' }).click();
  await page.getByRole('button', { name: 'Open the calendar' }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await expectLargeEnough(page, 'the calendar', '[data-slot=calendar]');
  await expect(page.locator('[data-slot=popover-content]')).toBeInViewport({ ratio: 1 });
});

test('a mouse keeps the smaller look', desktopOnly, async ({ page }) => {
  await page.goto('/transactions');
  await settle(page);
  const height = async (control: Locator) => (await control.first().boundingBox())?.height;
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  expect(await height(button('Add transaction'))).toBe(32);
  expect(await height(button('Filters'))).toBe(32);
  expect(await height(button('How to search'))).toBe(24);
  await button(/^To review/).click();
  const chip = page.locator('fieldset > span').filter({ has: button(/^Remove .*To review$/) });
  expect(await height(chip), 'a chip').toBe(28);

  await button(/^Actions for/)
    .first()
    .click();
  const item = page.getByRole('menuitem');
  await expect(item.first()).toBeVisible();
  await standStill(page);
  expect(await height(item), 'an item of a menu').toBe(28);
  await page.keyboard.press('Escape');
  await button('Add transaction').click();
  await button('Open the calendar').click();
  const day = page.locator('[data-slot=calendar] td button');
  await expect(day.first()).toBeVisible();
  await standStill(page);
  expect(await height(day), 'a day of a calendar').toBe(28);

  await page.goto('/calendar');
  await settle(page);
  expect(await height(page.getByRole('tab')), 'a tab').toBe(25);
  await page.goto('/spending');
  await settle(page);
  expect(await height(page.getByRole('combobox', { name: 'Compare with' })), 'a select').toBe(32);
});
