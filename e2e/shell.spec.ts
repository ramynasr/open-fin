import type { Page } from '@playwright/test';
import { mainNav, settingsNav } from '../src/web/lib/nav';
import { expect, test } from './test';

async function openFromMenu(page: Page, label: string) {
  const menuButton = page.getByRole('button', { name: 'Open menu' });
  if (await menuButton.isVisible()) await menuButton.click();
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: label, exact: true })
    .click();
}

async function expectPage(page: Page, label: string, path: string) {
  await expect(page).toHaveURL(path);
  await expect(page.getByRole('heading', { level: 1, name: label, exact: true })).toBeVisible();
  await expect(page).toHaveTitle(`${label} – Open Fin`);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${path}`).toBe(0);
}

test('every section opens from the menu', async ({ page }) => {
  await page.goto('/transactions');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  for (const { label, to } of mainNav) {
    await openFromMenu(page, label);
    if (to === '/settings') await expectPage(page, 'Categories', '/settings/categories');
    else await expectPage(page, label, to);
  }
});

test('every settings page opens from the settings menu', async ({ page }) => {
  await page.goto('/settings');
  const menu = page.getByRole('navigation', { name: 'Settings' });
  for (const { label, to } of settingsNav) {
    await menu.getByRole('link', { name: label, exact: true }).click();
    // The page with the notices themselves is called "Notifications" already.
    await expectPage(page, label === 'Notifications' ? 'Notification settings' : label, to);
  }
});

test('a direct link to a settings page shows its place in the menu', async ({ page }) => {
  await page.goto('/settings/preferences');
  const menu = page.getByRole('navigation', { name: 'Settings' });
  await expect(menu.getByRole('link', { name: 'Preferences' })).toBeInViewport({ ratio: 1 });
});

test('the theme follows the system until one is chosen, then persists', async ({
  page,
  freshApp,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(freshApp.url);
  await expect(page.locator('html')).toHaveClass('dark');
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await expect(page.locator('html')).not.toHaveClass('dark');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Use dark theme' })).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass('dark');
});

test('the theme follows a system change while the page is open', async ({ page, freshApp }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(freshApp.url);
  await expect(page.getByRole('button', { name: 'Use dark theme' })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass('dark');
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).not.toHaveClass('dark');
});

test('a browser that has not been here before shows the chosen theme and no other', async ({
  page,
  browser,
  freshApp,
}) => {
  const data = { theme: 'dark' };
  await page.request.patch(`${freshApp.url}/api/data/preferences`, { data });
  const context = await browser.newContext({ colorScheme: 'light' });
  await context.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seen });
    const look = () => {
      const { body, documentElement } = document;
      if (body && getComputedStyle(body).visibility === 'visible')
        seen.add(documentElement.classList.contains('dark') ? 'dark' : 'light');
      requestAnimationFrame(look);
    };
    look();
  });
  const stranger = await context.newPage();
  const seen = () =>
    stranger.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen]);
  // As over a slow network.
  await stranger.route('**/api/data/preferences', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.continue();
  });
  await stranger.goto(freshApp.url);
  await expect(stranger.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await seen()).toEqual(['dark']);

  // Without an answer it does not stay blank.
  await context.clearCookies();
  await stranger.evaluate(() => localStorage.clear());
  await stranger.unroute('**/api/data/preferences');
  let isStuck = true;
  await stranger.route('**/api/data/preferences', async (route) => {
    if (!isStuck) await route.continue();
  });
  await stranger.reload();
  await expect(stranger.getByRole('status')).toBeVisible();
  expect(await seen()).toEqual(['light']);

  // And in the end it says so, with a way on.
  const again = stranger.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible({ timeout: 10_000 });
  await expect(stranger.getByRole('navigation')).toHaveCount(0);
  // For the next request. The one that is under way stays without an answer.
  isStuck = false;
  await again.click();
  await expect(stranger.getByRole('heading', { level: 1 })).toBeVisible();
  await context.close();
});

test('the button for the theme goes back to that of the device', async ({ page, freshApp }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(freshApp.url);
  for (const name of ['Use dark theme', 'Use light theme', 'Use the same theme as this device']) {
    const saved = page.waitForResponse(
      (answer) =>
        answer.url().endsWith('/api/data/preferences') && answer.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name }).click();
    await saved;
  }
  await page.reload();
  await expect(page.getByRole('button', { name: 'Use dark theme' })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass('dark');
});

test('the shell works when the browser blocks storage', async ({ page, freshApp }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError');
      },
    });
  });
  await page.goto(freshApp.url);
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await expect(page.locator('html')).toHaveClass('dark');
});

test('on paper, any page is light and has no navigation around it', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/settings/tags');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByRole('banner')).toBeHidden();
});

test('on paper, no row of the categories is split over two pages', async ({ page }) => {
  await page.goto('/settings/categories');
  const rows = page
    .getByRole('button', { name: /^Actions for / })
    .locator('xpath=ancestor::li[1]/div');
  await expect(rows.first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  const breaks = await rows.evaluateAll((all) =>
    all.map((row) => getComputedStyle(row).breakInside),
  );
  expect(new Set(breaks)).toEqual(new Set(['avoid']));
});
