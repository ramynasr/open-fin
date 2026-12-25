import type { Page } from '@playwright/test';
import { addressOf, appPages, settle, uploadStatement } from './pages';
import { expect, test } from './test';

// Opens every page there is a route for, at both widths. A console error fails a test in e2e/test.ts.
// The gallery of components is only there in development, and has e2e/components.spec.ts.

/** The requests that failed, with their address, which the console leaves out. */
function failedRequests(page: Page): string[] {
  const failed: string[] = [];
  page.on('response', (response) => {
    if (response.status() < 400) return;
    failed.push(`${response.status()} ${response.request().method()} ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    // The page itself gave up on this one, for example because it has moved on to another address.
    const reason = request.failure()?.errorText;
    if (reason !== 'net::ERR_ABORTED')
      failed.push(`${reason} ${request.method()} ${request.url()}`);
  });
  return failed;
}

/** Opens a page and looks at what is the same for all: that it is there, whole, and fits. */
async function openWhole(page: Page, address: string, name: string | null) {
  const failed = failedRequests(page);
  await page.goto(address);
  await settle(page);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveCount(1);
  await expect(heading).toHaveText(name ?? /\S/);
  await expect(page.getByRole('heading', { name: /not found/i })).toHaveCount(0);
  // The whole page, or a part of it.
  await expect(page.getByText(/could not (load|be (shown|checked|searched))/)).toHaveCount(0);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'sideways scroll').toBe(0);
  expect(failed, 'failed requests').toEqual([]);
}

// Its settings are in the address, which only the list has.
test('/reports opens with a record: saved report', async ({ page }) => {
  await page.goto('/reports/saved');
  await settle(page);
  const link = page.getByRole('link', { name: 'Eating out, month by month', exact: true });
  const address = await link.getAttribute('href');
  expect(address).toContain('saved=');
  await openWhole(page, address ?? '', 'Eating out, month by month');
  await expect(page.getByRole('grid', { name: 'Spending by payee per month, CAD' })).toBeVisible();
});

for (const appPage of appPages()) {
  const { route, record } = appPage;
  const title = record ? `${route} opens with a record: ${record}` : `${route} opens`;

  if (record === 'import') {
    // It has to be made first, in a database that no other spec looks at.
    test(title, async ({ page, freshApp }) => {
      await uploadStatement(page, freshApp.url);
      const { path, name } = addressOf(appPage, freshApp.databasePath);
      await openWhole(page, freshApp.url + path, name);
    });
  } else {
    test(title, async ({ page, app }) => {
      const { path, name } = addressOf(appPage, app.databasePath);
      await openWhole(page, path, name);
    });
  }
}
